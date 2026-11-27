import { fetchWithAuth } from "./api";
import { activateChatGptFramesTab } from "./chatgpt-frames-api";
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
  /** Last failure reason — kept after status moves on to the next job. */
  lastError?: string;
};

type ResumeOptions = {
  mode: ResumeMode;
  initialPrompt: string;
  newChatEvery: number;
  delayMsBeforePoll: number;
  delayMsBetweenJobs: number;
  /** When false, all PDF/JSON imports go to manually. */
  routeToAuto?: boolean;
  /** Platforms allowed in data/auto when routeToAuto is true. */
  autoPlatforms?: string[];
};

let resumeRunning = false;
let resumeStop = false;
let resumeProgress: ResumeProgress | null = null;
let resumeRunId = 0;
let activeResumeTabId: number | null = null;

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

export async function stopResumeWorker(): Promise<void> {
  resumeStop = true;
  if (resumeProgress) {
    resumeProgress.status = "Stopping…";
  }
  chrome.runtime
    .sendMessage({
      type: "RESUME_PROGRESS",
      progress: resumeProgress ? { ...resumeProgress } : null,
    })
    .catch(() => {});

  if (activeResumeTabId != null) {
    await sendTabMessage(
      activeResumeTabId,
      { action: "chatgptCancelOperation" },
      { retries: 1, injectOnFail: false, slot: "resume" }
    ).catch(() => {});
  }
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
  const updatePath =
    options.mode === "update"
      ? "/api/extension/job-json/apply-updates"
      : "/api/extension/job-json/update";

  try {
    emit({ status: "Connecting to Session A…" });
    const tabId = await raceStop(ensureChatGptTabReady(undefined, "resume"));
    activeResumeTabId = tabId;
    throwIfStopped();
    // No chrome.debugger — keep the dashboard tab focused so ChatGPT is not throttled.
    try {
      await activateChatGptFramesTab(tabId);
    } catch {
      // ignore
    }
    await raceStop(sendTabMessage(tabId, { action: "chatgptPing" }, { slot: "resume" }));
    emit({ status: "Waiting for job-json… (keep dashboard Resume tab focused)" });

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

        const openNewChat = async (reason: string) => {
          emit({ status: reason });
          const onChatProgress = (msg: { type?: string; status?: string }) => {
            if (msg?.type === "RESUME_CHATGPT_PROGRESS" && typeof msg.status === "string") {
              emit({ status: msg.status });
            }
          };
          chrome.runtime.onMessage.addListener(onChatProgress as never);
          try {
            const newChat = await sendTabMessage<{ ok?: boolean; error?: string }>(
              tabId,
              {
                action: "chatgptNewChat",
                initialPrompt: options.initialPrompt,
                delayMsAfterCreate: 600,
                timeoutMs: 180000,
              },
              { slot: "resume" }
            );
            throwIfStopped();
            if (!newChat.ok) throw new Error(newChat.error || "Failed to create new chat");
            emit({
              status: "Initial prompt answered — ready to send job JSON.",
            });
            sinceNewChat = 0;
          } finally {
            chrome.runtime.onMessage.removeListener(onChatProgress as never);
          }
        };

        if (sinceNewChat === 0 || sinceNewChat >= options.newChatEvery) {
          await openNewChat("New ChatGPT chat + initial prompt…");
        }

        // Compact JSON like sidepanel — pretty-print nearly doubles size and slows ProseMirror insert.
        const jsonText = JSON.stringify(next.data);

        const isStickyChatError = (message: string) =>
          /CHATGPT_STUCK|still generating|Prompt input not found|Unable to set prompt|Could not insert|Send button not|did not start generating|message channel closed|timed out|frame response|Scraped ChatGPT prompt|job input JSON instead of update/i.test(
            message
          );

        const submitPrompt = async () => {
          // Display sleep / unfocused window throttles the chatgpt.com iframe so Copy
          // often grabs the user prompt instead of the assistant JSON.
          try {
            await activateChatGptFramesTab(tabId);
          } catch {
            // ignore
          }
          emit({
            status: `ChatGPT: insert + wait for reply (${jsonText.length} chars)…`,
          });
          const onChatProgress = (msg: { type?: string; status?: string }) => {
            if (msg?.type === "RESUME_CHATGPT_PROGRESS" && typeof msg.status === "string") {
              emit({ status: msg.status });
            }
          };
          chrome.runtime.onMessage.addListener(onChatProgress as never);
          try {
            return await sendTabMessage<{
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
            );
          } finally {
            chrome.runtime.onMessage.removeListener(onChatProgress as never);
          }
        };

        // Stop→Start works on the same large file because Start always opens a fresh chat.
        // Mid-run sticky generating / frozen composer → same recovery automatically.
        let submit = await submitPrompt();
        throwIfStopped();
        if (!submit.ok && isStickyChatError(submit.error || "")) {
          await openNewChat("ChatGPT stuck mid-chat — new chat + retry same job…");
          submit = await submitPrompt();
          throwIfStopped();
        }
        if (!submit.ok) throw new Error(submit.error || "ChatGPT submit failed");
        const code = String(submit.code || submit.raw || "").trim();
        if (!code) throw new Error("ChatGPT returned empty code");
        if (
          options.mode === "update" &&
          code.includes('"jd"') &&
          code.includes('"profile"') &&
          !code.includes('"original"')
        ) {
          throw new Error(
            "Scraped job input JSON instead of update patch — ChatGPT reply not captured"
          );
        }

        emit({ status: "Saving profile updates…" });
        const updateRes = await raceStop(
          fetchWithAuth(updatePath, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              options.mode === "update"
                ? {
                    json: jsonText,
                    data: next.data,
                    updates: code,
                    filename: next.filename || undefined,
                    file: next.file || undefined,
                  }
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
              body: JSON.stringify({
                ...(filePath ? { filePath } : { filename }),
                routeToAuto: options.routeToAuto !== false,
                autoPlatforms: options.autoPlatforms,
              }),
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
          lastError: undefined,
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
        const message = err instanceof Error ? err.message : "Resume job failed";
        // Persist failure so the job leaves the queue until Reset.
        try {
          await fetchWithAuth("/api/extension/job-json/mark-failed", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              storedAt: storedAt || undefined,
              filename: next.filename || undefined,
              filePath: next.file || undefined,
              error: message,
              phase: options.mode === "update" ? "update" : "generate",
            }),
          });
        } catch {
          // best-effort; exclusion still skips this run
        }
        // Only sticky ChatGPT UI failures need a fresh chat. JSON/apply errors
        // must not reset sinceNewChat to 0 (that opened a new chat after every fail).
        if (
          /CHATGPT_STUCK|still generating|Prompt input not found|Unable to set prompt|Could not insert|Send button not|did not start generating|message channel closed|timed out|frame response|hit your limit|try again later/i.test(
            message
          )
        ) {
          sinceNewChat = options.newChatEvery;
        } else {
          sinceNewChat += 1;
        }
        emit({
          status: message,
          failed: resumeProgress?.failed,
          processed: resumeProgress?.processed,
          lastError: message,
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
    if (myRunId === resumeRunId) {
      resumeRunning = false;
      resumeStop = false;
      activeResumeTabId = null;
      if (resumeProgress) resumeProgress.running = false;
    }
  }
}
