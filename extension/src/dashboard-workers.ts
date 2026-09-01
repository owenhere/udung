/**
 * Dashboard JobRight / Autobid / Resume control surface for chrome.runtime messages.
 * JobRight save uses the local Puppeteer runner (parallel BrowserContexts per profile).
 */

import { getHerexSessionCookieHeader } from "./api";
import { isBidBatchRunning, runBidBatch, stopBidBatch } from "./background-bid";
import {
  getResumeStatus,
  isResumeWorkerRunning,
  runResumeWorker,
  stopResumeWorker,
} from "./background-resume-worker";
import { runnerFetch } from "./jobright-runner-client";
import { getJobRightDuplicatePolicy, type JobRightDuplicatePolicy } from "./jobright-duplicate-policy";

export type JrJob = {
  profileId: string;
  profileName: string;
  targetSaves: number;
  delaySeconds: number;
};

type JrWorkerState = {
  profileId: string;
  profileName: string;
  target: number;
  saved: number;
  processed: number;
  skippedDuplicates: number;
  skippedNoMatch: number;
  skippedLinkedIn: number;
  skippedPersonio: number;
  status: string;
  phase?: string;
  running?: boolean;
};

type JrRunState = {
  running: boolean;
  stopRequested: boolean;
  workers: Record<string, JrWorkerState>;
  runId?: string;
  startedAt?: string;
};

let jrRun: JrRunState = {
  running: false,
  stopRequested: false,
  workers: {},
};

let bidProgress: Record<string, unknown> | null = null;

function mapRunnerRun(run: Record<string, unknown> | null | undefined): JrRunState {
  if (!run || typeof run !== "object") {
    return { running: false, stopRequested: false, workers: {} };
  }
  const workersIn = (run.workers || {}) as Record<string, Record<string, unknown>>;
  const workers: Record<string, JrWorkerState> = {};
  for (const [id, w] of Object.entries(workersIn)) {
    workers[id] = {
      profileId: String(w.profileId || id),
      profileName: String(w.profileName || id),
      target: Number(w.target) || 0,
      saved: Number(w.saved) || 0,
      processed: Number(w.processed) || 0,
      skippedDuplicates: Number(w.skippedDuplicates) || 0,
      skippedNoMatch: Number(w.skippedNoMatch) || 0,
      skippedLinkedIn: Number(w.skippedLinkedIn) || 0,
      skippedPersonio: Number(w.skippedPersonio) || 0,
      status: String(w.status || ""),
      phase: typeof w.phase === "string" ? w.phase : undefined,
      running: w.running === true,
    };
  }
  return {
    running: run.running === true,
    stopRequested: run.stopRequested === true,
    workers,
    runId: typeof run.runId === "string" ? run.runId : undefined,
    startedAt: typeof run.startedAt === "string" ? run.startedAt : undefined,
  };
}

export function getJobRightStatus() {
  return { run: jrRun };
}

/** Refresh cached status from the Puppeteer runner. */
export async function refreshJobRightStatusFromRunner(): Promise<JrRunState> {
  try {
    const data = await runnerFetch<{ run?: Record<string, unknown> | null }>("/api/run/status");
    jrRun = mapRunnerRun(data.run);
  } catch {
    // Keep last known state if runner is briefly unreachable mid-poll.
  }
  return jrRun;
}

export async function stopJobRightRun(): Promise<void> {
  jrRun.stopRequested = true;
  for (const w of Object.values(jrRun.workers)) {
    w.status = "Stopping…";
  }
  (globalThis as { __herexBulkStop?: boolean }).__herexBulkStop = true;
  try {
    await runnerFetch("/api/run/stop", { method: "POST", body: "{}" });
    await refreshJobRightStatusFromRunner();
  } catch {
    // Runner unreachable — don't leave the dashboard stuck in "running".
    jrRun.running = false;
    for (const w of Object.values(jrRun.workers)) {
      w.running = false;
      w.status = w.status || "Stopped (runner unreachable)";
    }
  }
}

/** Force-clear a stuck run when Stop did not update the UI. */
export async function resetJobRightRun(): Promise<void> {
  jrRun.stopRequested = true;
  try {
    await runnerFetch("/api/run/reset", { method: "POST", body: "{}" });
    await refreshJobRightStatusFromRunner();
  } catch {
    jrRun = { running: false, stopRequested: false, workers: {} };
  }
}

export function getBidDashboardStatus() {
  return {
    run: {
      running: isBidBatchRunning(),
      stopRequested: false,
      progress: bidProgress,
    },
  };
}

export function noteBidProgress(progress: Record<string, unknown>): void {
  bidProgress = progress;
}

export async function startJobRightRun(jobs: JrJob[]): Promise<void> {
  if (!jobs.length) throw new Error("Select at least one profile");

  const herexCookie = await getHerexSessionCookieHeader();
  if (!herexCookie) {
    throw new Error(
      "Not logged into HereX in this browser. Open http://localhost:3000 and sign in, then Start again."
    );
  }

  const duplicatePolicy: JobRightDuplicatePolicy = await getJobRightDuplicatePolicy();

  await runnerFetch("/api/run/start", {
    method: "POST",
    body: JSON.stringify({ jobs, herexCookie, ...duplicatePolicy }),
  });

  jrRun = {
    running: true,
    stopRequested: false,
    workers: Object.fromEntries(
      jobs.map((j) => [
        j.profileId,
        {
          profileId: j.profileId,
          profileName: j.profileName,
          target: j.targetSaves,
          saved: 0,
          processed: 0,
          skippedDuplicates: 0,
          skippedNoMatch: 0,
          skippedLinkedIn: 0,
          skippedPersonio: 0,
          status: "Queued (parallel runner)…",
          running: true,
        },
      ])
    ),
  };

  // Poll runner until finished so dashboard status stays fresh.
  const poll = async () => {
    while (true) {
      await refreshJobRightStatusFromRunner();
      if (!jrRun.running) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
  };
  void poll();
}

export async function startDashboardBid(opts: {
  runFolder: string;
  autoSubmit: boolean;
  useChatGpt: boolean;
  promptConditions?: string;
}): Promise<void> {
  if (isBidBatchRunning()) throw new Error("Bid batch already running");
  await runBidBatch({
    runFolder: opts.runFolder,
    autoSubmit: opts.autoSubmit,
    useChatGpt: opts.useChatGpt,
    promptConditions: opts.promptConditions,
    onProgress: (progress) => {
      bidProgress = progress as unknown as Record<string, unknown>;
      chrome.runtime
        .sendMessage({ type: "BID_PROGRESS", progress })
        .catch(() => {});
    },
  });
}

export function stopDashboardBid(): void {
  stopBidBatch();
}

export {
  getResumeStatus,
  isResumeWorkerRunning,
  runResumeWorker,
  stopResumeWorker,
};
