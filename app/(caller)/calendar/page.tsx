"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  addMonths,
  endOfMonth,
  endOfWeek,
  startOfMonth,
  startOfWeek,
  subMonths,
} from "date-fns";
import { useSession } from "next-auth/react";
import {
  InterviewCalendar,
  type CalendarCreateMode,
  type CalendarInterview,
  type CalendarUnavailable,
  type CreateRange,
} from "@/components/InterviewCalendar";
import { ScheduleInterviewForm } from "@/components/ScheduleInterviewForm";
import {
  formatTimeInTimezone,
  formatWhenInTimezone,
  readCalendarTimezone,
  timezoneLabel,
} from "@/lib/timezones";

type CallerOption = { _id: string; email: string; username?: string; role?: string };
type ProfileOption = { _id: string; name: string };

function toggleId(set: Set<string>, id: string): Set<string> {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

function formatRangeLabel(range: CreateRange, tz: string) {
  const start = formatWhenInTimezone(range.startsAt, tz);
  const end = formatTimeInTimezone(range.endsAt, tz);
  return `${start} – ${end} (${timezoneLabel(tz)})`;
}

export default function CalendarPage() {
  const { data: session } = useSession();
  const isAdmin = !!(session?.user as { isAdmin?: boolean } | undefined)?.isAdmin;
  const myId = (session?.user as { id?: string } | undefined)?.id || "";
  const [cursor, setCursor] = useState(() => new Date());
  const needed = useMemo(() => {
    const from = startOfWeek(startOfMonth(cursor)).getTime();
    const to = endOfWeek(endOfMonth(cursor)).getTime();
    return { from, to };
  }, [cursor]);

  const [interviews, setInterviews] = useState<CalendarInterview[]>([]);
  const [unavailable, setUnavailable] = useState<CalendarUnavailable[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState<{ from: number; to: number } | null>(null);
  const [createRange, setCreateRange] = useState<CreateRange | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const lastReload = useRef(0);

  const [callers, setCallers] = useState<CallerOption[]>([]);
  const [profiles, setProfiles] = useState<ProfileOption[]>([]);
  const [selectedCallerIds, setSelectedCallerIds] = useState<Set<string> | null>(null);
  const [selectedProfileIds, setSelectedProfileIds] = useState<Set<string> | null>(null);
  const [createMode, setCreateMode] = useState<CalendarCreateMode>(
    isAdmin ? "interview" : "unavailable"
  );
  const [unavailableForUserId, setUnavailableForUserId] = useState("");
  const [pendingUnavailable, setPendingUnavailable] = useState<CreateRange | null>(null);
  const [savingUnavailable, setSavingUnavailable] = useState(false);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [deletingUnavailable, setDeletingUnavailable] = useState(false);
  const [dialogError, setDialogError] = useState("");

  useEffect(() => {
    if (!isAdmin) {
      setCreateMode("unavailable");
      if (myId) setUnavailableForUserId(myId);
      return;
    }
    fetch("/api/users")
      .then((r) => r.json())
      .then((users) => {
        if (!Array.isArray(users)) return;
        const list = (users as CallerOption[]).filter((u) => u.role !== "bidder");
        setCallers(list);
        if (!unavailableForUserId && list[0]?._id) {
          setUnavailableForUserId(list[0]._id);
        }
      })
      .catch(() => {});
  }, [isAdmin, myId, unavailableForUserId]);

  useEffect(() => {
    if (!isAdmin) return;
    fetch("/api/profiles")
      .then((r) => r.json())
      .then((data) => {
        if (!Array.isArray(data)) return;
        setProfiles(
          data.map((p: { _id: string; profile?: { info?: { name?: string } }; name?: string }) => ({
            _id: String(p._id),
            name:
              p.profile?.info?.name?.trim() ||
              (typeof p.name === "string" ? p.name : "") ||
              "Profile",
          }))
        );
      })
      .catch(() => {});
  }, [isAdmin]);

  useEffect(() => {
    const covered =
      lastReload.current === reloadKey &&
      loaded &&
      needed.from >= loaded.from &&
      needed.to <= loaded.to;
    if (covered) return;
    lastReload.current = reloadKey;

    const from = startOfWeek(startOfMonth(subMonths(cursor, 1)));
    const to = endOfWeek(endOfMonth(addMonths(cursor, 2)));
    const params = new URLSearchParams({
      from: from.toISOString(),
      to: to.toISOString(),
    });
    const ac = new AbortController();
    const firstLoad = interviews.length === 0 && unavailable.length === 0;
    if (firstLoad) setLoading(true);
    Promise.all([
      fetch(`/api/interviews?${params}`, { signal: ac.signal }).then((r) => r.json()),
      fetch(`/api/unavailable?${params}`, { signal: ac.signal }).then((r) => r.json()),
    ])
      .then(([ivData, unData]) => {
        setInterviews(Array.isArray(ivData) ? ivData : []);
        setUnavailable(Array.isArray(unData) ? unData : []);
        setLoaded({ from: from.getTime(), to: to.getTime() });
        setLoading(false);
      })
      .catch((err) => {
        if (err?.name === "AbortError") return;
        setLoading(false);
      });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needed.from, needed.to, reloadKey]);

  const callerOptions = useMemo(() => {
    if (callers.length) return callers;
    const map = new Map<string, CallerOption>();
    for (const iv of interviews) {
      if (!iv.assigneeUserId) continue;
      if (!map.has(iv.assigneeUserId)) {
        map.set(iv.assigneeUserId, {
          _id: iv.assigneeUserId,
          email: iv.assigneeName || iv.assigneeUserId,
          username: iv.assigneeName || undefined,
        });
      }
    }
    for (const block of unavailable) {
      if (!map.has(block.userId)) {
        map.set(block.userId, {
          _id: block.userId,
          email: block.userName || block.userId,
          username: block.userName || undefined,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      (a.username || a.email).localeCompare(b.username || b.email)
    );
  }, [callers, interviews, unavailable]);

  const profileOptions = useMemo(() => {
    if (profiles.length) return profiles;
    const map = new Map<string, ProfileOption>();
    for (const iv of interviews) {
      if (!iv.profileId) continue;
      if (!map.has(iv.profileId)) {
        map.set(iv.profileId, {
          _id: iv.profileId,
          name: iv.profileName || "Profile",
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [profiles, interviews]);

  const activeCallerIds = selectedCallerIds ?? new Set(callerOptions.map((c) => c._id));
  const activeProfileIds = selectedProfileIds ?? new Set(profileOptions.map((p) => p._id));

  const filteredInterviews = useMemo(() => {
    if (!isAdmin) return interviews;
    return interviews.filter((iv) => {
      if (iv.assigneeUserId && !activeCallerIds.has(iv.assigneeUserId)) return false;
      if (iv.profileId && !activeProfileIds.has(iv.profileId)) return false;
      if (!iv.assigneeUserId && activeCallerIds.size < callerOptions.length) return false;
      return true;
    });
  }, [isAdmin, interviews, activeCallerIds, activeProfileIds, callerOptions.length]);

  const filteredUnavailable = useMemo(() => {
    if (!isAdmin) return unavailable;
    return unavailable.filter((block) => activeCallerIds.has(block.userId));
  }, [isAdmin, unavailable, activeCallerIds]);

  const pendingDeleteBlock = pendingDeleteId
    ? unavailable.find((b) => b._id === pendingDeleteId) ?? null
    : null;

  const confirmCreateUnavailable = async () => {
    if (!pendingUnavailable) return;
    const userId = isAdmin ? unavailableForUserId || myId : myId;
    if (!userId) {
      setDialogError("Select a caller in the sidebar before marking unavailable.");
      return;
    }
    setSavingUnavailable(true);
    setDialogError("");
    try {
      const tz = readCalendarTimezone();
      const res = await fetch("/api/unavailable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startsAt: pendingUnavailable.startsAt.toISOString(),
          endsAt: pendingUnavailable.endsAt.toISOString(),
          timezone: tz,
          userId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save unavailable time"
        );
      }
      if (data.block) {
        setUnavailable((prev) => [...prev, data.block as CalendarUnavailable]);
      } else {
        setReloadKey((k) => k + 1);
      }
      setPendingUnavailable(null);
    } catch (e) {
      setDialogError(e instanceof Error ? e.message : "Failed to save unavailable time");
    } finally {
      setSavingUnavailable(false);
    }
  };

  const confirmDeleteUnavailable = async () => {
    if (!pendingDeleteId) return;
    setDeletingUnavailable(true);
    setDialogError("");
    try {
      const res = await fetch(`/api/unavailable/${pendingDeleteId}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(typeof data.error === "string" ? data.error : "Delete failed");
      }
      setUnavailable((prev) => prev.filter((b) => b._id !== pendingDeleteId));
      setPendingDeleteId(null);
    } catch (e) {
      setDialogError(e instanceof Error ? e.message : "Delete failed");
    } finally {
      setDeletingUnavailable(false);
    }
  };

  const selectAllCallers = () => setSelectedCallerIds(null);
  const selectAllProfiles = () => setSelectedProfileIds(null);
  const displayTz = readCalendarTimezone();

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-8">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">Calendar</h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          {isAdmin
            ? "Filter by caller/profile · drag interviews or unavailable blocks · hover for notes."
            : "Your interviews · drag on the grid to mark unavailable time (no reason needed)."}
        </p>
      </div>

      {createRange && isAdmin && createMode === "interview" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-zinc-200 bg-white p-5 shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
            <h2 className="mb-4 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              New interview
            </h2>
            <ScheduleInterviewForm
              initialStartsAt={createRange.startsAt}
              initialEndsAt={createRange.endsAt}
              onCancel={() => setCreateRange(null)}
              onSaved={() => {
                setCreateRange(null);
                setReloadKey((k) => k + 1);
              }}
            />
          </div>
        </div>
      )}

      {pendingUnavailable ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-zinc-200 bg-white p-5 shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              Mark unavailable?
            </h2>
            <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
              Add a busy block for this time? No reason is required.
            </p>
            <p className="mt-3 rounded-lg bg-zinc-50 px-3 py-2 text-sm text-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">
              {formatRangeLabel(pendingUnavailable, displayTz)}
            </p>
            {isAdmin ? (
              <p className="mt-2 text-xs text-zinc-500">
                For:{" "}
                {callerOptions.find((c) => c._id === unavailableForUserId)?.username ||
                  callerOptions.find((c) => c._id === unavailableForUserId)?.email ||
                  "selected caller"}
              </p>
            ) : null}
            {dialogError ? (
              <p className="mt-3 text-sm text-red-600 dark:text-red-400">{dialogError}</p>
            ) : null}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={savingUnavailable}
                onClick={() => {
                  setPendingUnavailable(null);
                  setDialogError("");
                }}
                className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-600 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingUnavailable}
                onClick={() => void confirmCreateUnavailable()}
                className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
              >
                {savingUnavailable ? "Saving…" : "Add unavailable"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {pendingDeleteId ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-zinc-200 bg-white p-5 shadow-xl dark:border-zinc-700 dark:bg-zinc-900">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              Remove unavailable?
            </h2>
            <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
              This busy block will be deleted from the calendar.
            </p>
            {pendingDeleteBlock ? (
              <p className="mt-3 rounded-lg bg-zinc-50 px-3 py-2 text-sm text-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">
                {pendingDeleteBlock.userName || "Caller"}
                {" · "}
                {formatWhenInTimezone(
                  new Date(pendingDeleteBlock.startsAt),
                  pendingDeleteBlock.timezone || displayTz
                )}
                {" – "}
                {formatTimeInTimezone(
                  new Date(pendingDeleteBlock.endsAt),
                  pendingDeleteBlock.timezone || displayTz
                )}
              </p>
            ) : null}
            {dialogError ? (
              <p className="mt-3 text-sm text-red-600 dark:text-red-400">{dialogError}</p>
            ) : null}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={deletingUnavailable}
                onClick={() => {
                  setPendingDeleteId(null);
                  setDialogError("");
                }}
                className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-600 dark:hover:bg-zinc-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingUnavailable}
                onClick={() => void confirmDeleteUnavailable()}
                className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-500 disabled:opacity-50"
              >
                {deletingUnavailable ? "Removing…" : "Remove"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {loading && interviews.length === 0 ? (
        <p className="text-zinc-500">Loading...</p>
      ) : (
        <div className={`flex flex-col gap-4 lg:items-start ${isAdmin ? "lg:flex-row" : ""}`}>
          {isAdmin ? (
            <aside className="w-full shrink-0 rounded-xl border border-zinc-200 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 lg:w-64">
              <div className="mb-4">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    Callers
                  </h2>
                  <button
                    type="button"
                    onClick={selectAllCallers}
                    className="text-[11px] text-zinc-500 hover:underline"
                  >
                    All
                  </button>
                </div>
                <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                  {callerOptions.length === 0 ? (
                    <p className="text-xs text-zinc-500">No callers yet.</p>
                  ) : (
                    callerOptions.map((c) => {
                      const checked = activeCallerIds.has(c._id);
                      const label = c.username ? `${c.username}` : c.email;
                      return (
                        <label
                          key={c._id}
                          className="flex cursor-pointer items-start gap-2 text-xs text-zinc-700 dark:text-zinc-300"
                        >
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            checked={checked}
                            onChange={() => {
                              const base =
                                selectedCallerIds ?? new Set(callerOptions.map((x) => x._id));
                              setSelectedCallerIds(toggleId(base, c._id));
                            }}
                          />
                          <span className="min-w-0 break-words">{label}</span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="mb-4 border-t border-zinc-100 pt-4 dark:border-zinc-800">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    Profiles
                  </h2>
                  <button
                    type="button"
                    onClick={selectAllProfiles}
                    className="text-[11px] text-zinc-500 hover:underline"
                  >
                    All
                  </button>
                </div>
                <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                  {profileOptions.length === 0 ? (
                    <p className="text-xs text-zinc-500">No profiles yet.</p>
                  ) : (
                    profileOptions.map((p) => {
                      const checked = activeProfileIds.has(p._id);
                      return (
                        <label
                          key={p._id}
                          className="flex cursor-pointer items-start gap-2 text-xs text-zinc-700 dark:text-zinc-300"
                        >
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            checked={checked}
                            onChange={() => {
                              const base =
                                selectedProfileIds ?? new Set(profileOptions.map((x) => x._id));
                              setSelectedProfileIds(toggleId(base, p._id));
                            }}
                          />
                          <span className="min-w-0 break-words">{p.name}</span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="border-t border-zinc-100 pt-4 dark:border-zinc-800">
                <h2 className="mb-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Mark unavailable for
                </h2>
                <select
                  value={unavailableForUserId}
                  onChange={(e) => setUnavailableForUserId(e.target.value)}
                  className="w-full rounded-md border border-zinc-300 px-2 py-1.5 text-xs dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
                >
                  <option value="">Select caller…</option>
                  {callerOptions.map((c) => (
                    <option key={c._id} value={c._id}>
                      {c.username || c.email}
                    </option>
                  ))}
                </select>
                <p className="mt-2 text-[11px] leading-relaxed text-zinc-500">
                  Drag on day/week grid in Unavailable mode, then confirm in the dialog.
                </p>
              </div>
            </aside>
          ) : null}

          <div className="min-w-0 flex-1">
            <InterviewCalendar
              interviews={filteredInterviews}
              unavailable={filteredUnavailable}
              detailHref={(id) => `/interviews/${id}`}
              canCreate={isAdmin}
              canCreateUnavailable
              createMode={isAdmin ? createMode : "unavailable"}
              onCreateModeChange={isAdmin ? setCreateMode : undefined}
              cursor={cursor}
              onCursorChange={setCursor}
              onCreateRange={(r) => {
                setCreateMode("interview");
                setCreateRange(r);
              }}
              onCreateUnavailableRange={(r) => {
                setDialogError("");
                setPendingUnavailable(r);
              }}
              onDeleteInterview={
                isAdmin
                  ? async (id) => {
                      if (!confirm("Delete this scheduled interview?")) return;
                      const res = await fetch(`/api/interviews/${id}`, { method: "DELETE" });
                      if (!res.ok) {
                        const data = await res.json().catch(() => ({}));
                        alert(typeof data.error === "string" ? data.error : "Delete failed");
                        return;
                      }
                      setInterviews((prev) => prev.filter((iv) => iv._id !== id));
                    }
                  : undefined
              }
              onDeleteUnavailable={(id) => {
                setDialogError("");
                setPendingDeleteId(id);
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
