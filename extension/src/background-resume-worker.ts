import { fetchWithAuth } from "./api";
import { pulseChatGptDebugger, ensureChatGptDebuggerForSlot } from "./chatgpt-debugger";
import { ensureChatGptTabReady, sendTabMessage } from "./tab-messaging";

export type ResumeMode = "generate" | "update";

export type ResumeProgress = {
  running: boolean;
  mode: ResumeMode;
  status: string;
  processed: number;
  succeeded: number;
  failed: number;
  currentFile?: string;
  queueDepth: number;
};

type ResumeOptions = {
  mode: ResumeMode;
  initialPrompt: string;
  newChatEvery: number;
  delayMsBeforePoll: number;
  delayMsBetweenJobs: number;
};

let resumeRunning = false;
let resumeStop = false;
let resumeProgress: ResumeProgress | null = null;
let resumeRunId = 0;

/** Interruptible sleep — wakes early when stop is requested. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = () => {
      if (resumeStop || Date.now() - started >= ms) {
        resolve();
        return;
      }
      setTimeout(tick, Math.min(200, Math.max(50, ms - (Date.now() - started))));
    };
    tick();
  });
}

/** Reject with "Stopped" if the user hits Stop while `promise` is in flight. */
function raceStop<T>(promise: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    if (resumeStop) {
      reject(new Error("Stopped"));
      return;
    }
    const timer = setInterval(() => {
      if (resumeStop) {
        clearInterval(timer);
        reject(new Error("Stopped"));
      }
    }, 200);
    promise.then(
      (value) => {
        clearInterval(timer);
        resolve(value);
      },
      (err) => {
        clearInterval(timer);
        reject(err);
      }
    );
  });
}

export function isResumeWorkerRunning(): boolean {
  return resumeRunning;
}

export function getResumeStatus(): {
  run: { running: boolean; stopRequested: boolean; progress: ResumeProgress | null };
} {
  return {
    run: {
      running: resumeRunning,
      stopRequested: resumeStop,
      progress: resumeProgress,
    },
  };
}

export function stopResumeWorker(): void {
  resumeStop = true;
  resumeRunning = false;
  if (resumeProgress) {
    resumeProgress.running = false;
    resumeProgress.status = "Stopped";
  }
  chrome.runtime
    .sendMessage({
      type: "RESUME_PROGRESS",
      progress: resumeProgress ? { ...resumeProgress } : null,
    })
    .catch(() => {});
}

function emit(patch: Partial<ResumeProgress>) {
  if (!resumeProgress) return;
  Object.assign(resumeProgress, patch);
  chrome.runtime
    .sendMessage({ type: "RESUME_PROGRESS", progress: { ...resumeProgress } })
    .catch(() => {});
}

function throwIfStopped() {
  if (resumeStop) throw new Error("Stopped");
}

async function fetchNext(
  mode: ResumeMode,
  excluded: Set<string>
): Promise<{
  data: Record<string, unknown> | null;
  remaining: number;
  file?: string | null;
  filename?: string | null;
}> {
  const path =
    mode === "update"
      ? "/api/extension/job-json/next-for-update"
      : "/api/extension/job-json/next";
  const param =
    excluded.size > 0
      ? `?excludeStoredAt=${encodeURIComponent(Array.from(excluded).join(","))}`
      : "";
  const res = await raceStop(fetchWithAuth(`${path}${param}`));
  const body = (await res.json()) as {
    success?: boolean;
    remaining?: number;
    data?: Record<string, unknown> | null;
    file?: string | null;
    filename?: string | null;
    error?: string;
  };
  if (!res.ok || body.success === false) {
    throw new Error(body.error || "Failed to fetch next job-json");
  }
  return {
    data: body.data ?? null,
    remaining: body.remaining ?? 0,
    file: body.file,
    filename: body.filename,
  };
}

export async function runResumeWorker(options: ResumeOptions): Promise<void> {
  if (resumeRunning) throw new Error("Resume worker already running");
  const myRunId = ++resumeRunId;
  resumeRunning = true;
  resumeStop = false;
  resumeProgress = {
    running: true,
    mode: options.mode,
    status: "Starting…",
    processed: 0,
    succeeded: 0,
    failed: 0,
    queueDepth: 0,
  };
  emit({});

  const excluded = new Set<string>();
  let sinceNewChat = 0;
  let keepAlive: ReturnType<typeof setInterval> | null = null;
  const updatePath =
    options.mode === "update"
      ? "/api/extension/job-json/apply-updates"
      : "/api/extension/job-json/update";

  try {
    emit({ status: "Connecting to Session A…" });
    const tabId = await raceStop(ensureChatGptTabReady(undefined, "resume"));
    throwIfStopped();
    emit({ status: "Attaching debugger to Session A…" });
    await ensureChatGptDebuggerForSlot(tabId, "resume");
    await raceStop(sendTabMessage(tabId, { action: "chatgptPing" }, { slot: "resume" }));
    emit({ status: "Waiting for job-json… (ChatGPT can stay in background)" });

    // Keep debugger lifecycle active so ChatGPT works without focusing the tab.
    keepAlive = setInterval(() => {
      if (resumeStop) return;
      void pulseChatGptDebugger(tabId).catch(() => {});
    }, 4000);

    while (!resumeStop) {
      const next = await fetchNext(options.mode, excluded);
      throwIfStopped();
      emit({ queueDepth: next.remaining });

      if (!next.data || next.remaining <= 0) {
        emit({ status: "Idle — waiting for job-json…", currentFile: undefined });
        await sleep(3000);
        continue;
      }

      const storedAt =
        typeof next.data._storedAt === "string" ? next.data._storedAt.trim() : "";
      const fileLabel =
        next.filename ||
        (typeof next.data.company === "string" ? next.data.company : "job") ||
        "job";
      emit({ status: `Processing ${fileLabel}…`, currentFile: fileLabel });

      try {
        throwIfStopped();
        if (sinceNewChat === 0 || sinceNewChat >= options.newChatEvery) {
          emit({ status: "New ChatGPT chat + initial prompt…" });
          const newChat = await raceStop(
            sendTabMessage<{ ok?: boolean; error?: string }>(
              tabId,
              {
                action: "chatgptNewChat",
                initialPrompt: options.initialPrompt,
                delayMsAfterCreate: 1500,
                timeoutMs: 180000,
              },
              { slot: "resume" }
            )
          );
          throwIfStopped();
          if (!newChat.ok) throw new Error(newChat.error || "Failed to create new chat");
          sinceNewChat = 0;
        }

        // Pretty JSON inserts reliably into ProseMirror (single-line stringify often fails).
        const jsonText = JSON.stringify(next.data, null, 2);
        emit({ status: `Inserting job JSON (${jsonText.length} chars)…` });
        const submit = await raceStop(
          sendTabMessage<{
            ok?: boolean;
            code?: string;
            raw?: string;
            error?: string;
          }>(
            tabId,
            {
              action: "chatgptSubmitPrompt",
              prompt: jsonText,
              delayMsBeforePoll: options.delayMsBeforePoll,
              delayMsAfterDone: 800,
              timeoutMs: 600000,
            },
            { slot: "resume" }
          )
        );
        throwIfStopped();
        if (!submit.ok) throw new Error(submit.error || "ChatGPT submit failed");
        const code = String(submit.code || submit.raw || "").trim();
        if (!code) throw new Error("ChatGPT returned empty code");

        emit({ status: "Saving profile updates…" });
        const updateRes = await raceStop(
          fetchWithAuth(updatePath, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              options.mode === "update"
                ? { json: jsonText, data: next.data, updates: code }
                : { json: jsonText, data: next.data, code }
            ),
          })
        );
        throwIfStopped();
        const updateBody = (await updateRes.json()) as {
          success?: boolean;
          error?: string;
          file?: string;
        };
        if (!updateRes.ok || updateBody.success === false) {
          throw new Error(updateBody.error || "Update API failed");
        }

        const filePath = updateBody.file || next.file || "";
        const filename = next.filename || (filePath ? filePath.split(/[/\\]/).pop() : "");
        if (filePath || filename) {
          emit({ status: `Importing PDF for ${fileLabel}…` });
          const importRes = await raceStop(
            fetchWithAuth("/api/extension/job-json/import-one", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(filePath ? { filePath } : { filename }),
            })
          );
          throwIfStopped();
          const importBody = (await importRes.json()) as {
            success?: boolean;
            error?: string;
            reason?: string;
          };
          if (!importRes.ok || importBody.success === false) {
            throw new Error(importBody.error || importBody.reason || "Import failed");
          }
        }

        sinceNewChat += 1;
        if (resumeProgress) {
          resumeProgress.succeeded += 1;
          resumeProgress.processed += 1;
        }
        emit({
          status: `OK ${fileLabel}`,
          succeeded: resumeProgress?.succeeded,
          processed: resumeProgress?.processed,
        });
      } catch (err) {
        if (resumeStop || (err instanceof Error && err.message === "Stopped")) {
          break;
        }
        if (storedAt) excluded.add(storedAt);
        if (resumeProgress) {
          resumeProgress.failed += 1;
          resumeProgress.processed += 1;
        }
        emit({
          status: err instanceof Error ? err.message : "Resume job failed",
          failed: resumeProgress?.failed,
          processed: resumeProgress?.processed,
        });
      }

      if (resumeStop) break;
      await sleep(options.delayMsBetweenJobs);
    }

    emit({ running: false, status: "Stopped" });
  } catch (err) {
    const stopped = resumeStop || (err instanceof Error && err.message === "Stopped");
    emit({
      running: false,
      status: stopped
        ? "Stopped"
        : err instanceof Error
          ? err.message
          : "Resume worker failed",
    });
  } finally {
    if (keepAlive) clearInterval(keepAlive);
    // Leave debugger attached while frames tab stays open (like Interviewly).
    // Detach only if worker fully stops and user isn't mid-drive elsewhere.
    if (myRunId === resumeRunId) {
      resumeRunning = false;
      resumeStop = false;
      if (resumeProgress) resumeProgress.running = false;
    }
  }
}
