import type { Browser, BrowserContext } from "puppeteer";
import { loadSession } from "./sessions.js";
import { storeJob } from "./herex-api.js";
import {
  collectJobUrls,
  extractJobFromPage,
  isLinkedInUrl,
  isPersonioUrl,
  markJobApplied,
} from "./jobright-scrape.js";

export type WorkerProgress = {
  profileId: string;
  profileName: string;
  status: string;
  phase: string;
  target: number;
  saved: number;
  processed: number;
  skippedDuplicates: number;
  skippedNoMatch: number;
  skippedLinkedIn: number;
  skippedPersonio: number;
  running: boolean;
  lastError?: string;
  finished?: boolean;
};

export type WorkerOptions = {
  profileId: string;
  profileName: string;
  targetSaves: number;
  delayBetweenJobsMs: number;
  duplicateNever: boolean;
  duplicateGraceMonths: number;
  onProgress: (p: WorkerProgress) => void;
  shouldStop: () => boolean;
  registerContext?: (ctx: BrowserContext) => () => void;
};

function sleep(ms: number, shouldStop?: () => boolean): Promise<void> {
  const step = 400;
  return new Promise((resolve) => {
    let left = ms;
    const tick = () => {
      if (shouldStop?.()) {
        resolve();
        return;
      }
      if (left <= 0) {
        resolve();
        return;
      }
      const wait = Math.min(step, left);
      left -= wait;
      setTimeout(tick, wait);
    };
    tick();
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise
      .then((v) => {
        clearTimeout(timer);
        resolve(v);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

export async function runProfileWorker(
  browser: Browser,
  options: WorkerOptions
): Promise<WorkerProgress> {
  const progress: WorkerProgress = {
    profileId: options.profileId,
    profileName: options.profileName,
    status: "Starting…",
    phase: "starting",
    target: options.targetSaves,
    saved: 0,
    processed: 0,
    skippedDuplicates: 0,
    skippedNoMatch: 0,
    skippedLinkedIn: 0,
    skippedPersonio: 0,
    running: true,
  };
  const emit = (patch: Partial<WorkerProgress> = {}) => {
    Object.assign(progress, patch);
    options.onProgress({ ...progress });
  };

  const session = await loadSession(options.profileId);
  if (!session) {
    emit({
      running: false,
      finished: true,
      phase: "error",
      status: "No JobRight session. Connect this profile first.",
      lastError: "missing_session",
    });
    return progress;
  }

  let context: BrowserContext | null = null;
  let unregisterContext: (() => void) | undefined;
  const shouldStop = options.shouldStop;
  try {
    context = await browser.createBrowserContext();
    unregisterContext = options.registerContext?.(context);
    const page = await context.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    if (session.cookies.length > 0) {
      await page.setCookie(
        ...(session.cookies as Parameters<typeof page.setCookie>[0][])
      );
    }

    emit({ phase: "opening", status: "Opening JobRight recommend…" });
    await page.goto("https://jobright.ai/jobs/recommend", {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });
    await sleep(3000, shouldStop);

    if (/jobright\.ai\/(login|signin|sign-up)/i.test(page.url())) {
      emit({
        running: false,
        finished: true,
        phase: "error",
        status: "JobRight session expired — reconnect this profile.",
        lastError: "session_expired",
      });
      return progress;
    }

    const attempted = new Set<string>();
    const queue: string[] = [];
    let collectCycles = 0;
    const MAX_COLLECT = 20;
    const MAX_PROCESSED = Math.max(80, options.targetSaves * 15);

    while (
      progress.saved < options.targetSaves &&
      progress.processed < MAX_PROCESSED &&
      !shouldStop()
    ) {
      if (queue.length === 0) {
        collectCycles++;
        if (collectCycles > MAX_COLLECT) {
          emit({ status: "No more jobs to collect.", phase: "done" });
          break;
        }
        emit({
          phase: "collecting",
          status: `Collecting jobs (cycle ${collectCycles}, saved ${progress.saved}/${options.targetSaves})…`,
        });
        const batch = await withTimeout(
          collectJobUrls(page, 20, Array.from(attempted)),
          90_000,
          "Collect jobs"
        ).catch((err) => {
          emit({
            lastError: err instanceof Error ? err.message : "Collect failed",
            status: err instanceof Error ? err.message : "Collect failed",
          });
          return [] as string[];
        });
        if (shouldStop()) break;
        let added = 0;
        for (const url of batch) {
          if (!attempted.has(url) && !queue.includes(url)) {
            queue.push(url);
            added++;
          }
        }
        if (added === 0) {
          emit({ status: "No new job URLs found.", phase: "done" });
          break;
        }
      }

      const jobUrl = queue.shift();
      if (!jobUrl || attempted.has(jobUrl)) continue;
      if (shouldStop()) break;
      attempted.add(jobUrl);

      let detailPage = page;
      try {
        emit({
          phase: "extracting",
          status: `Saved ${progress.saved}/${options.targetSaves} · opening job…`,
        });
        detailPage = await context.newPage();
        await detailPage.goto(jobUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
        await sleep(2000, shouldStop);
        if (shouldStop()) break;

        const job = await withTimeout(
          extractJobFromPage(detailPage),
          45_000,
          "Extract job"
        );
        const applicationUrl = String(job.link || jobUrl).trim();

        if (isLinkedInUrl(applicationUrl) || isLinkedInUrl(jobUrl)) {
          progress.skippedLinkedIn++;
          emit({ status: `Skipped LinkedIn · saved ${progress.saved}/${options.targetSaves}` });
        } else if (isPersonioUrl(applicationUrl) || isPersonioUrl(jobUrl)) {
          progress.skippedPersonio++;
          emit({ status: `Skipped Personio · saved ${progress.saved}/${options.targetSaves}` });
        } else if (!job.ok) {
          emit({ status: job.error || "Extract failed" });
        } else {
          const result = await withTimeout(
            storeJob({
              profileId: options.profileId,
              company: job.company?.trim() || "",
              title: job.title?.trim() || "",
              jd: job.description?.trim() || "",
              link: applicationUrl,
              salary: job.salary?.trim() || "",
              duplicateNever: options.duplicateNever,
              duplicateGraceMonths: options.duplicateGraceMonths,
            }),
            60_000,
            "Save job"
          );

          if (result.ok) {
            progress.saved += 1;
            emit({
              status: `Saved ${progress.saved}/${options.targetSaves}`,
            });
          } else if (result.duplicate) {
            progress.skippedDuplicates++;
            emit({
              status: `Duplicate skip · saved ${progress.saved}/${options.targetSaves}`,
            });
          } else if (
            result.skipped &&
            (result.reason === "no_matching_profiles" ||
              result.reason === "unclassified_role" ||
              result.reason === "no_savable_profiles")
          ) {
            progress.skippedNoMatch++;
            emit({
              status: `Role mismatch skip · saved ${progress.saved}/${options.targetSaves}`,
            });
          } else {
            emit({ status: result.error || `Store failed (${result.status})` });
          }
        }

        try {
          await markJobApplied(detailPage);
        } catch {
          // ignore mark failures
        }
      } catch (err) {
        emit({
          lastError: err instanceof Error ? err.message : "Job failed",
          status: err instanceof Error ? err.message : "Job failed",
        });
      } finally {
        progress.processed++;
        emit({});
        if (detailPage !== page) {
          await detailPage.close().catch(() => {});
        }
        // Return list page to recommend for next collect
        if (page.url().includes("/jobs/info/")) {
          await page.goto("https://jobright.ai/jobs/recommend", {
            waitUntil: "domcontentloaded",
            timeout: 60000,
          });
          await sleep(1500, shouldStop);
        }
        await sleep(options.delayBetweenJobsMs, shouldStop);
      }
    }

    const stopped = shouldStop();
    const doneStatus = stopped
      ? `Stopped at ${progress.saved}/${options.targetSaves}`
      : progress.saved >= options.targetSaves
        ? `Target reached: ${progress.saved}/${options.targetSaves}`
        : `Finished: ${progress.saved}/${options.targetSaves} saved`;
    emit({
      running: false,
      finished: true,
      phase: "complete",
      status: doneStatus,
    });
  } catch (err) {
    emit({
      running: false,
      finished: true,
      phase: "error",
      status: err instanceof Error ? err.message : "Worker failed",
      lastError: err instanceof Error ? err.message : "Worker failed",
    });
  } finally {
    unregisterContext?.();
    if (context) {
      await context.close().catch(() => {});
    }
  }

  return progress;
}
