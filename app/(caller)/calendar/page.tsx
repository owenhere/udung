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
  type CalendarInterview,
  type CreateRange,
} from "@/components/InterviewCalendar";
import { ScheduleInterviewForm } from "@/components/ScheduleInterviewForm";

export default function CalendarPage() {
  const { data: session } = useSession();
  const isAdmin = !!(session?.user as { isAdmin?: boolean } | undefined)?.isAdmin;
  const [cursor, setCursor] = useState(() => new Date());
  const needed = useMemo(() => {
    const from = startOfWeek(startOfMonth(cursor)).getTime();
    const to = endOfWeek(endOfMonth(cursor)).getTime();
    return { from, to };
  }, [cursor]);

  const [interviews, setInterviews] = useState<CalendarInterview[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState<{ from: number; to: number } | null>(null);
  const [createRange, setCreateRange] = useState<CreateRange | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const lastReload = useRef(0);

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
    const firstLoad = interviews.length === 0;
    if (firstLoad) setLoading(true);
    fetch(`/api/interviews?${params}`, { signal: ac.signal })
      .then((r) => r.json())
      .then((data) => {
        setInterviews(Array.isArray(data) ? data : []);
        setLoaded({ from: from.getTime(), to: to.getTime() });
        setLoading(false);
      })
      .catch((err) => {
        if (err?.name === "AbortError") return;
        setLoading(false);
      });
    return () => ac.abort();
    // cursor is only used to expand the prefetch window when needed changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needed.from, needed.to, reloadKey]);

  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-zinc-900 dark:text-zinc-100">Calendar</h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          {isAdmin
            ? "Day / week / month / agenda · drag to create · hover events for notes · click to open."
            : "Day / week / month / agenda · hover events for notes · click to open details."}
        </p>
      </div>

      {createRange && isAdmin && (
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

      {loading && interviews.length === 0 ? (
        <p className="text-zinc-500">Loading...</p>
      ) : (
        <InterviewCalendar
          interviews={interviews}
          detailHref={(id) => `/interviews/${id}`}
          canCreate={isAdmin}
          cursor={cursor}
          onCursorChange={setCursor}
          onCreateRange={(r) => setCreateRange(r)}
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
        />
      )}
    </div>
  );
}
