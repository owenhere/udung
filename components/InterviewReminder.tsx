"use client";

import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { format } from "date-fns";

type UpcomingInterview = {
  _id: string;
  title: string;
  startsAt: string;
  company?: string;
  timezone?: string;
  round?: number;
};

const WINDOW_MS = 30 * 60 * 1000;
const POLL_MS = 30_000;
const ACTIVE_KEY = "udung-interview-reminders-active";
const DISMISSED_PREFIX = "udung-interview-reminders-dismissed:";

function readActive(): UpcomingInterview[] {
  try {
    const raw = sessionStorage.getItem(ACTIVE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (iv): iv is UpcomingInterview =>
        !!iv &&
        typeof iv === "object" &&
        typeof (iv as UpcomingInterview)._id === "string" &&
        typeof (iv as UpcomingInterview).title === "string" &&
        typeof (iv as UpcomingInterview).startsAt === "string"
    );
  } catch {
    return [];
  }
}

function writeActive(list: UpcomingInterview[]) {
  try {
    if (list.length) sessionStorage.setItem(ACTIVE_KEY, JSON.stringify(list));
    else sessionStorage.removeItem(ACTIVE_KEY);
  } catch {
    /* ignore */
  }
}

function isDismissed(id: string) {
  try {
    return sessionStorage.getItem(DISMISSED_PREFIX + id) === "1";
  } catch {
    return false;
  }
}

function markDismissed(id: string) {
  try {
    sessionStorage.setItem(DISMISSED_PREFIX + id, "1");
  } catch {
    /* ignore */
  }
}

function mergeActive(prev: UpcomingInterview[], incoming: UpcomingInterview[]) {
  const byId = new Map(prev.map((iv) => [iv._id, iv]));
  for (const iv of incoming) byId.set(iv._id, iv);
  return [...byId.values()].sort(
    (a, b) => +new Date(a.startsAt) - +new Date(b.startsAt)
  );
}

function minutesUntil(startsAt: string) {
  return Math.max(1, Math.round((+new Date(startsAt) - Date.now()) / 60000));
}

function reminderLabel(startsAt: string) {
  const diffMs = +new Date(startsAt) - Date.now();
  if (diffMs <= 0) return "Interview starting now";
  const mins = minutesUntil(startsAt);
  return `Interview in ${mins} min`;
}

function ReminderCard({
  interview,
  onOpen,
  onDismiss,
}: {
  interview: UpcomingInterview;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  return (
    <div
      role="alert"
      className="relative rounded-lg border border-amber-200 bg-amber-50 p-3 pr-9 shadow-lg dark:border-amber-800 dark:bg-amber-950"
    >
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={onDismiss}
        className="absolute top-2 right-2 rounded p-1 text-amber-700 hover:bg-amber-100 dark:text-amber-200 dark:hover:bg-amber-900"
      >
        <svg viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4" aria-hidden>
          <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
        </svg>
      </button>
      <button type="button" onClick={onOpen} className="w-full text-left">
        <div className="text-sm font-semibold text-amber-950 dark:text-amber-100">
          {reminderLabel(interview.startsAt)}
        </div>
        <div className="mt-0.5 text-sm text-amber-900 dark:text-amber-200">
          {interview.title}
        </div>
        <div className="text-xs text-amber-800 dark:text-amber-300">
          {[
            interview.company,
            interview.round ? `Round ${interview.round}` : null,
            format(new Date(interview.startsAt), "h:mm a"),
          ]
            .filter(Boolean)
            .join(" · ")}
        </div>
      </button>
    </div>
  );
}

export function InterviewReminder() {
  const { status } = useSession();
  const router = useRouter();
  const [active, setActive] = useState<UpcomingInterview[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setActive(readActive());
    setReady(true);
  }, []);

  const dismiss = useCallback((id: string) => {
    markDismissed(id);
    setActive((prev) => {
      const next = prev.filter((iv) => iv._id !== id);
      writeActive(next);
      return next;
    });
  }, []);

  const open = useCallback(
    (id: string) => {
      markDismissed(id);
      setActive((prev) => {
        const next = prev.filter((iv) => iv._id !== id);
        writeActive(next);
        return next;
      });
      router.push(`/interviews/${id}`);
    },
    [router]
  );

  const persist = useCallback((next: UpcomingInterview[]) => {
    setActive(next);
    writeActive(next);
  }, []);

  const checkUpcoming = useCallback(async () => {
    if (status !== "authenticated" || !ready) return;
    const now = Date.now();
    const from = new Date(now - 60_000).toISOString();
    const to = new Date(now + WINDOW_MS).toISOString();
    try {
      const res = await fetch(
        `/api/interviews?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
      );
      if (!res.ok) return;
      const data = await res.json();
      if (!Array.isArray(data)) return;

      const due = (data as UpcomingInterview[]).filter((iv) => {
        if (isDismissed(iv._id)) return false;
        const t = +new Date(iv.startsAt);
        return t > now - 60_000 && t <= now + WINDOW_MS;
      });

      const current = readActive();
      const kept = current.filter((iv) => !isDismissed(iv._id));
      const merged = mergeActive(kept, due);
      if (merged.length !== current.length || merged.some((iv, i) => iv._id !== current[i]?._id)) {
        persist(merged);
      }

      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        for (const iv of due) {
          if (current.some((x) => x._id === iv._id)) continue;
          const mins = minutesUntil(iv.startsAt);
          const body = [
            iv.company,
            iv.round ? `Round ${iv.round}` : null,
            format(new Date(iv.startsAt), "h:mm a"),
            mins > 0 ? `in ${mins} min` : "starting now",
          ]
            .filter(Boolean)
            .join(" · ");
          try {
            const n = new Notification(
              mins > 0 ? `Interview in ${mins} min: ${iv.title}` : `Interview now: ${iv.title}`,
              {
                body,
                tag: `interview-${iv._id}`,
                requireInteraction: true,
              }
            );
            n.onclick = () => {
              window.focus();
              open(iv._id);
              n.close();
            };
          } catch {
            /* ignore */
          }
        }
      }
    } catch {
      /* ignore */
    }
  }, [status, ready, persist, open]);

  useEffect(() => {
    if (status !== "authenticated") return;
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      Notification.requestPermission().catch(() => {});
    }
  }, [status]);

  useEffect(() => {
    if (status !== "authenticated" || !ready) return;
    checkUpcoming();
    const id = setInterval(checkUpcoming, POLL_MS);
    return () => clearInterval(id);
  }, [status, ready, checkUpcoming]);

  if (!ready || active.length === 0) return null;

  return (
    <div className="fixed top-14 right-3 z-[90] flex w-[min(22rem,calc(100vw-1.5rem))] flex-col gap-2">
      {active.map((iv) => (
        <ReminderCard
          key={iv._id}
          interview={iv}
          onOpen={() => open(iv._id)}
          onDismiss={() => dismiss(iv._id)}
        />
      ))}
    </div>
  );
}
