import type { Browser, BrowserContext } from "puppeteer";
import { config } from "./config.js";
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
};

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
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
  try {
    context = await browser.createBrowserContext();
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
    await sleep(3000);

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
      !options.shouldStop()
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
        const batch = await collectJobUrls(page, 20, Array.from(attempted));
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
      attempted.add(jobUrl);

      let detailPage = page;
      try {
        emit({
          phase: "extracting",
          status: `Saved ${progress.saved}/${options.targetSaves} · opening job…`,
        });
        detailPage = await context.newPage();
        await detailPage.goto(jobUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
        await sleep(2000);

        const job = await extractJobFromPage(detailPage);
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
          const result = await storeJob({
            profileId: options.profileId,
            company: job.company?.trim() || "",
            title: job.title?.trim() || "",
            jd: job.description?.trim() || "",
            link: applicationUrl,
            salary: job.salary?.trim() || "",
            duplicateNever: options.duplicateNever,
            duplicateGraceMonths: options.duplicateGraceMonths,
          });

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
          await sleep(1500);
        }
        await sleep(options.delayBetweenJobsMs);
      }
    }

    const doneStatus =
      progress.saved >= options.targetSaves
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
    if (context) {
      await context.close().catch(() => {});
    }
  }

  return progress;
}

export { config };
