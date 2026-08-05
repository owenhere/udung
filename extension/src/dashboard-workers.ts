/**
 * Dashboard JobRight / Autobid / Resume control surface for chrome.runtime messages.
 * JobRight: per-profile cookie session → sequential bulk save on the Chrome tab.
 */

import { getBaseUrl } from "./api";
import { isBidBatchRunning, runBidBatch, stopBidBatch } from "./background-bid";
import {
  getResumeStatus,
  isResumeWorkerRunning,
  runResumeWorker,
  stopResumeWorker,
} from "./background-resume-worker";
import { hasJobRightSession, prepareJobRightTabForProfile } from "./jobright-sessions";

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
  status: string;
};

type JrRunState = {
  running: boolean;
  stopRequested: boolean;
  workers: Record<string, JrWorkerState>;
};

let jrRun: JrRunState = {
  running: false,
  stopRequested: false,
  workers: {},
};

let bidProgress: Record<string, unknown> | null = null;

export function getJobRightStatus() {
  return { run: jrRun };
}

export function stopJobRightRun(): void {
  jrRun.stopRequested = true;
  // Also signal in-progress bulk via shared flag
  (globalThis as { __udungBulkStop?: boolean }).__udungBulkStop = true;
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

type BulkResult = {
  ok?: boolean;
  error?: string;
  results?: Array<{
    success?: boolean;
    duplicate?: boolean;
    skippedNoMatch?: boolean;
    linkedin?: boolean;
  }>;
};

/** Run startBulkJobExtraction via internal message (same SW). */
function runBulkViaMessage(payload: Record<string, unknown>): Promise<BulkResult> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ action: "startBulkJobExtraction", ...payload }, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve((response || {}) as BulkResult);
    });
  });
}

export async function startJobRightRun(jobs: JrJob[]): Promise<void> {
  if (jrRun.running) throw new Error("JobRight run already running");
  if (!jobs.length) throw new Error("Select at least one profile");

  (globalThis as { __udungBulkStop?: boolean }).__udungBulkStop = false;
  jrRun = {
    running: true,
    stopRequested: false,
    workers: {},
  };
  for (const job of jobs) {
    jrRun.workers[job.profileId] = {
      profileId: job.profileId,
      profileName: job.profileName,
      target: job.targetSaves,
      saved: 0,
      processed: 0,
      skippedDuplicates: 0,
      skippedNoMatch: 0,
      skippedLinkedIn: 0,
      status: "Queued",
    };
  }

  const baseUrl = await getBaseUrl();

  try {
    for (const job of jobs) {
      if (jrRun.stopRequested) break;
      const w = jrRun.workers[job.profileId];
      if (!w) continue;

      const connected = await hasJobRightSession(job.profileId);
      if (!connected) {
        w.status = "No JobRight session — Connect → Save session first";
        continue;
      }

      try {
        w.status = "Applying JobRight session cookies…";
        await prepareJobRightTabForProfile(job.profileId);
      } catch (err) {
        w.status =
          err instanceof Error ? err.message : "Failed to apply JobRight session";
        continue;
      }

      if (jrRun.stopRequested) {
        w.status = "Stopped";
        break;
      }

      w.status = "Running (this profile’s JobRight account)…";

      const onProgress = (msg: {
        type?: string;
        phase?: string;
        status?: string;
        success?: number;
        processed?: number;
        skipped?: number;
        skippedNoMatch?: number;
        skippedLinkedIn?: number;
      }) => {
        if (msg.type !== "BULK_PROGRESS") return;
        w.saved = msg.success ?? w.saved;
        w.processed = msg.processed ?? w.processed;
        w.skippedDuplicates = msg.skipped ?? w.skippedDuplicates;
        w.skippedNoMatch = msg.skippedNoMatch ?? w.skippedNoMatch;
        w.skippedLinkedIn = msg.skippedLinkedIn ?? w.skippedLinkedIn;
        w.status = msg.status || w.status;
        if (msg.phase === "complete" || msg.phase === "error") {
          chrome.runtime.onMessage.removeListener(onProgress as never);
        }
      };
      chrome.runtime.onMessage.addListener(onProgress as never);

      const result = await runBulkViaMessage({
        maxJobs: job.targetSaves,
        delayBetweenJobsMs: Math.round(job.delaySeconds * 1000),
        profileId: job.profileId,
        baseUrl,
      });

      chrome.runtime.onMessage.removeListener(onProgress as never);

      if (jrRun.stopRequested || (globalThis as { __udungBulkStop?: boolean }).__udungBulkStop) {
        w.status = "Stopped";
        break;
      }
      if (!result.ok) {
        w.status = result.error || "Failed";
      } else {
        w.status = "Done";
      }
    }
  } finally {
    jrRun.running = false;
    jrRun.stopRequested = false;
    (globalThis as { __udungBulkStop?: boolean }).__udungBulkStop = false;
  }
}

export async function startDashboardBid(opts: {
  runFolder: string;
  limit: number;
  autoSubmit: boolean;
  useChatGpt: boolean;
  promptConditions?: string;
}): Promise<void> {
  if (isBidBatchRunning()) throw new Error("Bid batch already running");
  await runBidBatch({
    runFolder: opts.runFolder,
    limit: opts.limit,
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
