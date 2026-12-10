import { useCallback, useEffect, useRef, useState } from "react";
import { fetchWithAuth, logoutExtension } from "../api";
import { uploadResumeInPage, type ResumeUploadResult } from "../bidder/resume-upload";

type BidderProfile = {
  id: string;
  name: string;
  title: string;
  location: string;
  email: string;
  phone: string;
  linkedin: string;
  address: string;
  zipcode: string;
  dob: string;
  ssnLast4: string;
  unbidCount: number;
};

type BidderJob = {
  profileId: string;
  profileName: string;
  relativePath: string;
  filename: string;
  company: string;
  title: string;
  link: string;
  status: string;
  note: string;
  pdfAvailable: boolean;
  screenshotAvailable?: boolean;
};

const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: "applied", label: "Applied" },
  { value: "expired", label: "Expired" },
  { value: "not_exist", label: "Not exist" },
  { value: "other", label: "Other" },
];

const PROFILE_FIELDS: { label: string; key: keyof BidderProfile }[] = [
  { label: "Email", key: "email" },
  { label: "Phone", key: "phone" },
  { label: "Location", key: "location" },
  { label: "Title", key: "title" },
  { label: "LinkedIn", key: "linkedin" },
  { label: "Address", key: "address" },
  { label: "Zip", key: "zipcode" },
  { label: "DOB", key: "dob" },
  { label: "SSN", key: "ssnLast4" },
];

function jobKey(job: { profileId: string; relativePath: string }) {
  return `${job.profileId}:${job.relativePath}`;
}

function isDone(status: string) {
  return STATUS_OPTIONS.some((s) => s.value === status);
}

async function copyText(value: string) {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    // ignore
  }
}

function captureJobTab(tabId?: number): Promise<string> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type: "captureJobTab", tabId }, (res) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      if (!res?.ok || typeof res.dataUrl !== "string") {
        reject(new Error(res?.error || "Could not capture the job screen"));
        return;
      }
      resolve(res.dataUrl);
    });
  });
}

export function BidderPanel({
  username,
  email,
  isAdmin = false,
  onLoggedOut,
}: {
  username: string;
  email: string;
  isAdmin?: boolean;
  onLoggedOut: () => void;
}) {
  const [profiles, setProfiles] = useState<BidderProfile[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [jobs, setJobs] = useState<BidderJob[]>([]);
  const [unbidTotal, setUnbidTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [openingId, setOpeningId] = useState("");
  const [error, setError] = useState("");
  const [savingKey, setSavingKey] = useState("");
  const [otherNotes, setOtherNotes] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState<{ label: string; value: string } | null>(null);
  const copiedTimer = useRef<number | null>(null);
  const [capturedKeys, setCapturedKeys] = useState<Record<string, boolean>>({});
  const [otherOpen, setOtherOpen] = useState<Record<string, boolean>>({});
  const [uploadingKey, setUploadingKey] = useState("");
  const [uploadedKeys, setUploadedKeys] = useState<Record<string, boolean>>({});
  const tabIds = useRef<Record<string, number>>({});
  const openingLock = useRef(false);
  const [closingTabs, setClosingTabs] = useState(false);

  const rememberTabs = async () => {
    await chrome.storage.session.set({ bidderOpenedTabs: { ...tabIds.current } });
  };

  const selected = profiles.find((p) => p.id === selectedId) ?? profiles[0] ?? null;

  const loadOverview = useCallback(async (keepJobs = false) => {
    setError("");
    const res = await fetchWithAuth("/api/extension/bidder/overview");
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || "Failed to load bidder data");
    }
    const list = Array.isArray((data as { profiles?: BidderProfile[] }).profiles)
      ? (data as { profiles: BidderProfile[] }).profiles
      : [];
    const opened = Array.isArray((data as { opened?: BidderJob[] }).opened)
      ? (data as { opened: BidderJob[] }).opened
      : [];
    setProfiles(list);
    setUnbidTotal(Number((data as { unbidTotal?: number }).unbidTotal) || 0);
    setSelectedId((prev) => {
      if (prev && list.some((p) => p.id === prev)) return prev;
      const withOpened = opened[0]?.profileId;
      if (withOpened && list.some((p) => p.id === withOpened)) return withOpened;
      return list[0]?.id ?? "";
    });
    if (!keepJobs) {
      setJobs(opened);
    }
    return opened;
  }, []);

  useEffect(() => {
    setLoading(true);
    loadOverview()
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load"))
      .finally(() => setLoading(false));
  }, [loadOverview]);

  useEffect(() => {
    return () => {
      if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!copied) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current);
      setCopied(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [copied]);

  useEffect(() => {
    void chrome.storage.session.get("bidderOpenedTabs").then((stored) => {
      const map = stored.bidderOpenedTabs;
      if (!map || typeof map !== "object") return;
      const next: Record<string, number> = {};
      for (const [key, value] of Object.entries(map as Record<string, unknown>)) {
        if (typeof value === "number") next[key] = value;
      }
      tabIds.current = { ...next, ...tabIds.current };
    });
  }, []);

  const openTabsForJobs = async (nextJobs: BidderJob[]) => {
    for (const job of nextJobs) {
      if (!job.link) continue;
      const tab = await chrome.tabs.create({ url: job.link, active: false });
      if (tab.id != null) tabIds.current[jobKey(job)] = tab.id;
    }
    await rememberTabs();
    const first = nextJobs.find((j) => tabIds.current[jobKey(j)] != null);
    if (first) {
      const id = tabIds.current[jobKey(first)];
      if (id != null) await chrome.tabs.update(id, { active: true }).catch(() => {});
    }
  };

  const openFive = useCallback(async (profileId: string) => {
    if (openingLock.current) return;
    openingLock.current = true;
    setOpeningId(profileId);
    setSelectedId(profileId);
    setError("");
    try {
      const res = await fetchWithAuth("/api/extension/bidder/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profileId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error((data as { error?: string }).error || "Failed to open jobs");
      }
      const nextJobs = Array.isArray((data as { jobs?: BidderJob[] }).jobs)
        ? (data as { jobs: BidderJob[] }).jobs
        : [];
      if (!nextJobs.length) {
        setError("No more jobs for this profile");
        setJobs((prev) => prev.filter((j) => j.profileId !== profileId));
      } else {
        await openTabsForJobs(nextJobs);
        setJobs((prev) => [...prev.filter((j) => j.profileId !== profileId), ...nextJobs]);
      }
      await loadOverview(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to open jobs");
    } finally {
      setOpeningId("");
      openingLock.current = false;
    }
  }, [loadOverview]);

  const uploadScreenshot = async (job: BidderJob) => {
    const key = jobKey(job);
    const dataUrl = await captureJobTab(tabIds.current[key]);
    const res = await fetchWithAuth("/api/extension/bidder/screenshot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        profileId: job.profileId,
        relativePath: job.relativePath,
        image: dataUrl,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || "Failed to save screenshot");
    }
    setCapturedKeys((prev) => ({ ...prev, [key]: true }));
    setJobs((prev) =>
      prev.map((j) => (jobKey(j) === key ? { ...j, screenshotAvailable: true } : j))
    );
  };

  const setStatus = async (job: BidderJob, status: string, noteOverride?: string) => {
    const key = jobKey(job);
    if (!isAdmin && status === "applied" && !capturedKeys[key]) {
      window.alert("Capture the job screen before clicking Applied.");
      return;
    }
    if (status === "other" && noteOverride === undefined && !otherOpen[key] && job.status !== "other") {
      setOtherOpen((prev) => ({ ...prev, [key]: true }));
      return;
    }
    setSavingKey(key);
    setError("");
    try {
      const res = await fetchWithAuth("/api/extension/bidder/status", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          profileId: job.profileId,
          relativePath: job.relativePath,
          status,
          note: status === "other" ? noteOverride ?? otherNotes[key] ?? "" : "",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error((data as { error?: string }).error || "Failed to update status");
      }
      const nextJobs = jobs.map((j) =>
        jobKey(j) === key
          ? { ...j, status, note: status === "other" ? noteOverride ?? otherNotes[key] ?? "" : j.note }
          : j
      );
      setJobs(nextJobs);
      await loadOverview(true);
      const batch = nextJobs.filter((j) => j.profileId === job.profileId);
      if (batch.length > 0 && batch.every((j) => isDone(j.status))) {
        await openFive(job.profileId);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update status");
    } finally {
      setSavingKey("");
    }
  };

  const blobToBase64 = async (blob: Blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  };

  const tabForJob = async (job: BidderJob) => {
    const stored = tabIds.current[jobKey(job)];
    if (stored != null) {
      try {
        const tab = await chrome.tabs.get(stored);
        if (tab.id != null) return tab.id;
      } catch {
        // Fall back to the active application tab.
      }
    }
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (active?.id == null) throw new Error("Open the job application page first");
    return active.id;
  };

  const uploadResume = async (job: BidderJob) => {
    const key = jobKey(job);
    setUploadingKey(key);
    setError("");
    try {
      const params = new URLSearchParams({
        profileId: job.profileId,
        relativePath: job.relativePath,
      });
      const res = await fetchWithAuth(`/api/extension/bidder/pdf?${params.toString()}`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error((data as { error?: string }).error || "Resume PDF not found");
      }
      const pdfBase64 = await blobToBase64(await res.blob());
      const tabId = await tabForJob(job);
      const run = () =>
        chrome.scripting.executeScript({
          target: { tabId, allFrames: true },
          func: uploadResumeInPage,
          args: [pdfBase64],
        });
      let results = await run();
      const succeeded = (items: typeof results) =>
        items.some((item) => (item.result as ResumeUploadResult | undefined)?.ok);
      if (!succeeded(results)) {
        await new Promise((resolve) => window.setTimeout(resolve, 700));
        results = await run();
      }
      if (!succeeded(results)) {
        const reason = results
          .map((item) => (item.result as ResumeUploadResult | undefined)?.error)
          .find((message) => message && message !== "No resume upload found on this page");
        throw new Error(reason || "Could not find the resume upload on this page");
      }
      setUploadedKeys((prev) => ({ ...prev, [key]: true }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Resume upload failed");
    } finally {
      setUploadingKey("");
    }
  };

  const downloadPdf = async (job: BidderJob) => {
    try {
      const params = new URLSearchParams({
        profileId: job.profileId,
        relativePath: job.relativePath,
      });
      const res = await fetchWithAuth(`/api/extension/bidder/pdf?${params.toString()}`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error((data as { error?: string }).error || "PDF not found");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = job.filename.replace(/\.json$/i, ".pdf");
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "PDF download failed");
    }
  };

  const closeOpenedJobs = async () => {
    setClosingTabs(true);
    setError("");
    try {
      const ids = new Set<number>();
      for (const id of Object.values(tabIds.current)) {
        try {
          const tab = await chrome.tabs.get(id);
          const tabUrl = tab.url || tab.pendingUrl || "";
          if (tab.id != null && /^https?:/i.test(tabUrl)) ids.add(tab.id);
        } catch {
          // The tab was already closed.
        }
      }
      const links = jobs.map((job) => job.link).filter(Boolean);
      const tabs = await chrome.tabs.query({});
      for (const tab of tabs) {
        if (tab.id == null) continue;
        if (ids.has(tab.id)) continue;
        const tabUrl = tab.url || tab.pendingUrl || "";
        if (!/^https?:/i.test(tabUrl)) continue;
        const matches = links.some((link) => {
          try {
            const current = new URL(tabUrl);
            const original = new URL(link);
            return current.origin === original.origin && current.pathname === original.pathname;
          } catch {
            return tabUrl === link;
          }
        });
        if (matches) ids.add(tab.id);
      }
      await Promise.all(
        Array.from(ids).map((id) => chrome.tabs.remove(id).catch(() => undefined))
      );
      tabIds.current = {};
      await rememberTabs();
      const res = await fetchWithAuth("/api/extension/bidder/initial", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error((data as { error?: string }).error || "Could not reset opened jobs");
      }
      setJobs([]);
      setCapturedKeys({});
      setOtherOpen({});
      setOtherNotes({});
      setUploadingKey("");
      setUploadedKeys({});
      setCopied(null);
      setError("");
      await loadOverview();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not close opened jobs");
    } finally {
      setClosingTabs(false);
    }
  };

  const profileJobs = selected ? jobs.filter((j) => j.profileId === selected.id) : [];
  const unfinished = profileJobs.filter((j) => !isDone(j.status));
  const doneCount = profileJobs.filter((j) => isDone(j.status)).length;

  return (
    <div className="bidder-shell">
      <div className="bidder-top">
        <div>
          <h2 className="bidder-brand">Bidder</h2>
          <p className="bidder-sub">
            {username || email} · {unbidTotal} left
          </p>
        </div>
        <div className="bidder-top-actions">
          <button
            type="button"
            className="bidder-ghost"
            disabled={closingTabs}
            onClick={() => void closeOpenedJobs()}
          >
            {closingTabs ? "Resetting…" : "Initial"}
          </button>
          <button
            type="button"
            className="bidder-ghost"
            onClick={() => {
              setLoading(true);
              loadOverview()
                .catch((e) => setError(e instanceof Error ? e.message : "Failed to load"))
                .finally(() => setLoading(false));
            }}
          >
            Refresh
          </button>
          <button
            type="button"
            className="bidder-ghost"
            onClick={async () => {
              await logoutExtension();
              onLoggedOut();
            }}
          >
            Log out
          </button>
        </div>
      </div>

      {loading ? <p className="bidder-empty">Loading…</p> : null}
      {error ? <p className="error">{error}</p> : null}
      {copied ? (
        <div className="bidder-toast" role="status" aria-live="polite">
          <button
            type="button"
            className="bidder-toast-card"
            onClick={() => {
              if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current);
              setCopied(null);
            }}
          >
            <strong>Copied {copied.label}</strong>
            <span>{copied.value}</span>
          </button>
        </div>
      ) : null}

      {!loading && profiles.length === 0 ? (
        <p className="bidder-empty">No profiles assigned yet.</p>
      ) : null}

      {profiles.length > 0 ? (
        <div className="bidder-chips">
          {profiles.map((profile) => (
            <button
              key={profile.id}
              type="button"
              className={`bidder-chip${selected?.id === profile.id ? " active" : ""}`}
              onClick={() => setSelectedId(profile.id)}
            >
              {profile.name || "Profile"} · {profile.unbidCount}
            </button>
          ))}
        </div>
      ) : null}

      {selected ? (
        <div className="bidder-card">
          <div className="bidder-profile-head">
            <strong>{selected.name || "Profile"}</strong>
            <span className="bidder-count">{selected.unbidCount} not bid yet</span>
          </div>
          <div className="bidder-fields">
            {PROFILE_FIELDS.map(({ label, key }) => {
              const value = String(selected[key] ?? "");
              if (!value) return null;
              return (
                <button
                  key={label}
                  type="button"
                  className="bidder-field"
                  onClick={() => {
                    void copyText(value);
                    setCopied({ label, value });
                    if (copiedTimer.current != null) window.clearTimeout(copiedTimer.current);
                    copiedTimer.current = window.setTimeout(() => setCopied(null), 2600);
                  }}
                  title="Copy"
                >
                  <span>{label}</span>
                  <b>{value}</b>
                </button>
              );
            })}
          </div>
          {profileJobs.length === 0 ? (
            <button
              type="button"
              className="bidder-start"
              disabled={!!openingId || selected.unbidCount === 0}
              onClick={() => void openFive(selected.id)}
            >
              {openingId === selected.id ? "Opening…" : "Start 5 jobs"}
            </button>
          ) : null}
        </div>
      ) : null}

      {profileJobs.length > 0 ? (
        <div>
          <div className="bidder-progress">
            <span>
              {doneCount}/{profileJobs.length} done
            </span>
            <span>{unfinished.length ? "Finish this batch" : "Opening next 5…"}</span>
          </div>
          {profileJobs.map((job) => {
            const key = jobKey(job);
            const done = isDone(job.status);
            const captured = !!capturedKeys[key];
            return (
              <div key={key} className={`bidder-job${done ? " done" : ""}`}>
                <span className="bidder-job-name" title={`${job.company || "Company"} · ${job.title || ""}`}>
                  {job.company || "Company"}
                  {job.title ? ` · ${job.title}` : ""}
                </span>
                <div className="bidder-job-line">
                  {job.link ? (
                    <button
                      type="button"
                      className="bidder-mini"
                      onClick={() => {
                        const tabId = tabIds.current[key];
                        if (tabId != null) {
                          void chrome.tabs.update(tabId, { active: true });
                        } else {
                          void chrome.tabs.create({ url: job.link, active: true }).then((tab) => {
                            if (tab.id != null) {
                              tabIds.current[key] = tab.id;
                              void rememberTabs();
                            }
                          });
                        }
                      }}
                    >
                      Open
                    </button>
                  ) : null}
                  {job.pdfAvailable ? (
                    <button type="button" className="bidder-mini" onClick={() => void downloadPdf(job)}>
                      PDF
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={`bidder-mini${uploadedKeys[key] ? " captured" : ""}`}
                    disabled={uploadingKey === key || savingKey === key}
                    onClick={() => void uploadResume(job)}
                  >
                    {uploadingKey === key ? "Uploading…" : uploadedKeys[key] ? "Uploaded" : "Upload resume"}
                  </button>
                  <button
                    type="button"
                    className={`bidder-mini${captured ? " captured" : ""}`}
                    disabled={savingKey === key}
                    onClick={() => {
                      setSavingKey(key);
                      uploadScreenshot(job)
                        .catch((e) => setError(e instanceof Error ? e.message : "Capture failed"))
                        .finally(() => setSavingKey(""));
                    }}
                  >
                    Capture
                  </button>
                  <select
                    className="bidder-status-select"
                    value={
                      otherOpen[key] || job.status === "other"
                        ? "other"
                        : isDone(job.status)
                          ? job.status
                          : ""
                    }
                    disabled={savingKey === key || !!openingId}
                    onChange={(e) => {
                      const value = e.target.value;
                      if (!value) return;
                      void setStatus(job, value);
                    }}
                  >
                    <option value="">Bid status</option>
                    {STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                {otherOpen[key] || job.status === "other" ? (
                  <input
                    className="bidder-note"
                    value={otherNotes[key] ?? job.note ?? ""}
                    onChange={(e) =>
                      setOtherNotes((prev) => ({ ...prev, [key]: e.target.value }))
                    }
                    autoFocus
                    onBlur={(e) => void setStatus(job, "other", e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.currentTarget.blur();
                      }
                    }}
                    placeholder="Note"
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
