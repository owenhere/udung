"use client";

import { useEffect, useMemo, useState } from "react";
import type { ProfileInfo, ResumeData } from "@/types";
import {
  identityComplete,
  missingIdentityFields,
  PROFILE_IDENTITY_LABELS,
  profileDataToResume,
} from "@/lib/profile-identity";
import {
  TIMEZONE_OPTIONS,
  formatDateTimeLocalInTimezone,
  persistCalendarTimezone,
  readCalendarTimezone,
  shiftDateTimeLocalToTimezone,
  writeCalendarTimezone,
  zonedIsoString,
} from "@/lib/timezones";
import { MeetingTimeRangePicker } from "@/components/MeetingTimeRangePicker";
import { RichNotesEditor } from "@/components/RichNotesEditor";

type CallerOption = { _id: string; email: string; username?: string; role?: string };
type ApplicationOption = {
  _id: string;
  associatedProfile?: string;
  associatedJob?: {
    company?: string;
    title?: string;
    description?: string;
    link?: string;
    aboutCompany?: string;
  };
  resume?: ResumeData;
};
type ProfileOption = {
  _id: string;
  profile: {
    info?: Partial<ProfileInfo>;
    summary?: string;
    skills?: ResumeData["skills"];
    education?: ResumeData["education"];
    experience?: ResumeData["experience"];
    certifications?: ResumeData["certifications"];
  };
};

function normalizeApplication(raw: Record<string, unknown>): ApplicationOption | null {
  const id =
    typeof raw._id === "string"
      ? raw._id
      : raw._id && typeof raw._id === "object" && "toString" in raw._id
        ? String((raw._id as { toString(): string }).toString())
        : "";
  if (!id) return null;
  return {
    _id: id,
    associatedProfile:
      raw.associatedProfile == null ? undefined : String(raw.associatedProfile),
    associatedJob: (raw.associatedJob ?? {}) as ApplicationOption["associatedJob"],
    resume: raw.resume as ResumeData | undefined,
  };
}

type Props = {
  initialTitle?: string;
  initialCompany?: string;
  initialStartsAt?: Date | string | null;
  initialEndsAt?: Date | string | null;
  /** When set, application is linked automatically (no picker UI). */
  applicationId?: string;
  initialProfileId?: string;
  /** Prefill assigned caller (used when scheduling the next round). */
  initialAssigneeUserId?: string;
  onCancel: () => void;
  onSaved: (id: string) => void;
};

export function ScheduleInterviewForm({
  initialTitle = "",
  initialCompany = "",
  initialStartsAt = null,
  initialEndsAt = null,
  applicationId,
  initialProfileId,
  initialAssigneeUserId = "",
  onCancel,
  onSaved,
}: Props) {
  const [callers, setCallers] = useState<CallerOption[]>([]);
  const [profiles, setProfiles] = useState<ProfileOption[]>([]);
  const [title, setTitle] = useState(initialTitle);
  const [company, setCompany] = useState(initialCompany);
  const [details, setDetails] = useState("");
  const [startsAtLocal, setStartsAtLocal] = useState(() => {
    const tz = readCalendarTimezone();
    if (initialStartsAt) {
      const d = new Date(initialStartsAt);
      if (!Number.isNaN(d.getTime())) return formatDateTimeLocalInTimezone(d, tz);
    }
    const d = new Date(Date.now() + 60 * 60 * 1000);
    d.setMinutes(0, 0, 0);
    return formatDateTimeLocalInTimezone(d, tz);
  });
  const [endsAtLocal, setEndsAtLocal] = useState(() => {
    const tz = readCalendarTimezone();
    if (initialEndsAt) {
      const d = new Date(initialEndsAt);
      if (!Number.isNaN(d.getTime())) return formatDateTimeLocalInTimezone(d, tz);
    }
    if (initialStartsAt) {
      const d = new Date(initialStartsAt);
      if (!Number.isNaN(d.getTime())) {
        return formatDateTimeLocalInTimezone(
          new Date(d.getTime() + 30 * 60 * 1000),
          tz
        );
      }
    }
    const d = new Date(Date.now() + 60 * 60 * 1000);
    d.setMinutes(0, 0, 0);
    return formatDateTimeLocalInTimezone(
      new Date(d.getTime() + 30 * 60 * 1000),
      tz
    );
  });
  const [timezone, setTimezone] = useState(readCalendarTimezone);

  useEffect(() => {
    fetch("/api/me")
      .then((r) => r.json())
      .then((data) => {
        if (typeof data.calendarTimezone === "string" && data.calendarTimezone) {
          const tz = data.calendarTimezone;
          setStartsAtLocal((prev) => shiftDateTimeLocalToTimezone(prev, timezone, tz));
          setEndsAtLocal((prev) =>
            prev ? shiftDateTimeLocalToTimezone(prev, timezone, tz) : prev
          );
          setTimezone(tz);
          writeCalendarTimezone(tz);
        }
      })
      .catch(() => {});
    // timezone is the initial value only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [assigneeUserId, setAssigneeUserId] = useState(initialAssigneeUserId);
  const [selectedApplicationId, setSelectedApplicationId] = useState(applicationId ?? "");
  const [selectedProfileId, setSelectedProfileId] = useState("");
  /** Kept in memory for submit; not shown in UI. */
  const [resumeSnapshot, setResumeSnapshot] = useState<ResumeData | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [appPrefillDone, setAppPrefillDone] = useState(false);

  useEffect(() => {
    Promise.all([
      fetch("/api/users").then((r) => r.json()),
      fetch("/api/profiles").then((r) => r.json()),
    ])
      .then(([users, profs]) => {
        if (Array.isArray(users)) {
          const callersOnly = users.filter((u: { role?: string }) => u.role !== "bidder");
          setCallers(callersOnly);
          if (initialAssigneeUserId) {
            setAssigneeUserId(initialAssigneeUserId);
          } else if (!assigneeUserId && callersOnly[0]?._id) {
            setAssigneeUserId(String(callersOnly[0]._id));
          }
        }
        if (Array.isArray(profs)) setProfiles(profs);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (initialTitle) setTitle(initialTitle);
  }, [initialTitle]);
  useEffect(() => {
    if (initialCompany) setCompany(initialCompany);
  }, [initialCompany]);
  useEffect(() => {
    if (applicationId) setSelectedApplicationId(applicationId);
  }, [applicationId]);
  useEffect(() => {
    if (!initialProfileId || selectedProfileId) return;
    const p = profiles.find((x) => x._id === initialProfileId);
    if (!p) return;
    setSelectedProfileId(initialProfileId);
    applyResumeFromProfile(p);
  }, [initialProfileId, profiles, selectedProfileId]);
  useEffect(() => {
    if (!initialStartsAt) return;
    const d = new Date(initialStartsAt);
    if (!Number.isNaN(d.getTime())) {
      setStartsAtLocal(formatDateTimeLocalInTimezone(d, timezone));
    }
    // Keep the drag-created instant; don't reset when the user changes timezone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialStartsAt]);
  useEffect(() => {
    if (!initialEndsAt) return;
    const d = new Date(initialEndsAt);
    if (!Number.isNaN(d.getTime())) {
      setEndsAtLocal(formatDateTimeLocalInTimezone(d, timezone));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialEndsAt]);

  const selectedProfile = useMemo(
    () => profiles.find((p) => p._id === selectedProfileId) ?? null,
    [profiles, selectedProfileId]
  );

  const applyResumeFromProfile = (p: ProfileOption) => {
    setResumeSnapshot(
      profileDataToResume({
        info: {
          name: p.profile.info?.name ?? "",
          title: p.profile.info?.title ?? "",
          location: p.profile.info?.location ?? "",
          email: p.profile.info?.email ?? "",
          phone: p.profile.info?.phone ?? "",
          linkedin: p.profile.info?.linkedin ?? "",
          dob: p.profile.info?.dob,
          address: p.profile.info?.address,
          zipcode: p.profile.info?.zipcode,
          ssnLast4: p.profile.info?.ssnLast4,
        },
        summary: p.profile.summary ?? "",
        skills: p.profile.skills ?? [],
        education: p.profile.education ?? [],
        experience: p.profile.experience ?? [],
        certifications: p.profile.certifications ?? [],
      })
    );
  };

  // Auto-link application: fill profile/company/title/resume silently. Details stay empty.
  useEffect(() => {
    if (!applicationId || appPrefillDone) return;
    let cancelled = false;

    async function prefill() {
      try {
        const res = await fetch(`/api/applications/${applicationId}`);
        const raw = await res.json();
        if (!res.ok || cancelled) return;
        const app = normalizeApplication(raw as Record<string, unknown>);
        if (!app) return;

        let profs = profiles;
        if (profs.length === 0) {
          const pr = await fetch("/api/profiles").then((r) => r.json());
          if (Array.isArray(pr)) {
            profs = pr;
            if (!cancelled) setProfiles(pr);
          }
        }

        if (cancelled) return;

        setSelectedApplicationId(app._id);
        const job = app.associatedJob;
        if (job?.company) setCompany(job.company);
        const builtTitle = [job?.company, job?.title].filter(Boolean).join(" — ");
        if (builtTitle) setTitle(builtTitle);

        const pid = app.associatedProfile ? String(app.associatedProfile) : "";
        if (pid) setSelectedProfileId(pid);

        // Prefer tailored application resume; fall back to profile only if needed.
        if (app.resume) {
          setResumeSnapshot(app.resume);
        } else if (pid) {
          const p = profs.find((x) => x._id === pid);
          if (p) applyResumeFromProfile(p);
        }

        setAppPrefillDone(true);
      } catch {
        // ignore
      }
    }

    void prefill();
    return () => {
      cancelled = true;
    };
  }, [applicationId, profiles, appPrefillDone]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!title.trim() || !startsAtLocal || !timezone || !assigneeUserId) {
      setError("Title, start time, timezone, and assignee are required.");
      return;
    }
    if (!selectedProfileId && !selectedApplicationId) {
      setError("Select a profile.");
      return;
    }

    if (selectedProfile && !identityComplete(selectedProfile.profile.info)) {
      const miss = missingIdentityFields(selectedProfile.profile.info)
        .map((k) => PROFILE_IDENTITY_LABELS[k])
        .join(", ");
      setError(
        `Selected profile is missing identity fields: ${miss}. Edit the profile Identity tab first.`
      );
      return;
    }

    // Ensure resume snapshot exists when we have a profile
    let snapshot = resumeSnapshot;
    if (!snapshot && selectedProfile) {
      applyResumeFromProfile(selectedProfile);
      snapshot = profileDataToResume({
        info: {
          name: selectedProfile.profile.info?.name ?? "",
          title: selectedProfile.profile.info?.title ?? "",
          location: selectedProfile.profile.info?.location ?? "",
          email: selectedProfile.profile.info?.email ?? "",
          phone: selectedProfile.profile.info?.phone ?? "",
          linkedin: selectedProfile.profile.info?.linkedin ?? "",
          dob: selectedProfile.profile.info?.dob,
          address: selectedProfile.profile.info?.address,
          zipcode: selectedProfile.profile.info?.zipcode,
          ssnLast4: selectedProfile.profile.info?.ssnLast4,
        },
        summary: selectedProfile.profile.summary ?? "",
        skills: selectedProfile.profile.skills ?? [],
        education: selectedProfile.profile.education ?? [],
        experience: selectedProfile.profile.experience ?? [],
        certifications: selectedProfile.profile.certifications ?? [],
      });
    }

    setSaving(true);
    try {
      const res = await fetch("/api/interviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          company: company.trim() || undefined,
          details: details,
          startsAt: zonedIsoString(startsAtLocal, timezone),
          endsAt: endsAtLocal ? zonedIsoString(endsAtLocal, timezone) : null,
          timezone,
          assigneeUserId,
          applicationId: selectedApplicationId || undefined,
          profileId: selectedProfileId || undefined,
          resumeSnapshot: snapshot || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Failed to schedule");
        setSaving(false);
        return;
      }
      onSaved(data.id as string);
    } catch {
      setError("Failed to schedule");
      setSaving(false);
    }
  };

  const identityMissing = selectedProfile
    ? missingIdentityFields(selectedProfile.profile.info)
    : [];

  const timezoneOptions = TIMEZONE_OPTIONS.some((t) => t.value === timezone)
    ? TIMEZONE_OPTIONS
    : [{ value: timezone, label: timezone }, ...TIMEZONE_OPTIONS];

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-3">
      <div>
        <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
          Title
        </label>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
          className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
        />
      </div>
      <div>
        <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
          Company
        </label>
        <input
          value={company}
          onChange={(e) => setCompany(e.target.value)}
          placeholder="Company name"
          className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
        />
      </div>
      <div>
        <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
          Details
        </label>
        <RichNotesEditor value={details} onChange={setDetails} minHeight="8rem" />
        {selectedApplicationId ? (
          <p className="mt-1 text-[11px] text-zinc-500">
            Linked to application automatically. Add meeting link and notes above.
          </p>
        ) : null}
      </div>

      <div>
        <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
          Profile
        </label>
        <select
          value={selectedProfileId}
          onChange={(e) => {
            const id = e.target.value;
            setSelectedProfileId(id);
            const p = profiles.find((x) => x._id === id);
            if (p) applyResumeFromProfile(p);
          }}
          className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
        >
          <option value="">— Select profile —</option>
          {profiles.map((p) => {
            const name = p.profile?.info?.name ?? p._id;
            const ok = identityComplete(p.profile?.info);
            return (
              <option key={p._id} value={p._id}>
                {name}
                {ok ? "" : " (identity incomplete)"}
              </option>
            );
          })}
        </select>
        {selectedProfile && identityMissing.length > 0 && (
          <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
            Missing:{" "}
            {identityMissing.map((k) => PROFILE_IDENTITY_LABELS[k]).join(", ")}. Open Profile →
            Identity and fill these before scheduling.
          </p>
        )}
      </div>

      <div>
        <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
          Assign caller
        </label>
        <select
          value={assigneeUserId}
          onChange={(e) => setAssigneeUserId(e.target.value)}
          required
          className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
        >
          <option value="">— Select caller —</option>
          {assigneeUserId && !callers.some((c) => c._id === assigneeUserId) ? (
            <option value={assigneeUserId}>Current caller</option>
          ) : null}
          {callers.map((c) => (
            <option key={c._id} value={c._id}>
              {c.username ? `${c.username} (${c.email})` : c.email}
              {c.role === "admin" ? " · admin" : ""}
            </option>
          ))}
        </select>
        {callers.length === 0 ? (
          <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">
            No users loaded. Sign in as admin and add a caller in User management.
          </p>
        ) : null}
      </div>

      <MeetingTimeRangePicker
        startValue={startsAtLocal}
        endValue={endsAtLocal}
        onStartChange={setStartsAtLocal}
        onEndChange={setEndsAtLocal}
      />
      <div>
        <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
          Timezone
        </label>
        <select
          value={timezone}
          onChange={(e) => {
            const tz = e.target.value;
            setStartsAtLocal((prev) => shiftDateTimeLocalToTimezone(prev, timezone, tz));
            setEndsAtLocal((prev) =>
              prev ? shiftDateTimeLocalToTimezone(prev, timezone, tz) : prev
            );
            setTimezone(tz);
            void persistCalendarTimezone(tz);
          }}
          className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
        >
          {timezoneOptions.map((tz) => (
            <option key={tz.value} value={tz.value}>
              {tz.label}
            </option>
          ))}
        </select>
      </div>
      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      <div className="flex justify-end gap-2 pt-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-md px-4 py-2 text-sm font-medium text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
        >
          {saving ? "Saving…" : "Schedule"}
        </button>
      </div>
    </form>
  );
}
