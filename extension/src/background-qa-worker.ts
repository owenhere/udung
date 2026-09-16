import { fetchNextQaJob, failQaJob, submitQaAnswer } from "./qa-api";
import {
  normalizeQuestionKey,
  parseBatchQaJsonResponse,
  parseLeverBatchQaJsonResponse,
  parseSingleQaJsonResponse,
  looksLikeBatchJson,
  extractGptBatchRefusalMessage,
} from "./chatgpt-parse";
import { activateChatGptFramesTab } from "./chatgpt-frames-api";
import { ensureChatGptTabReady, isConnectionError, sendTabMessage } from "./tab-messaging";

const QA_WORKER_RUNNING_KEY = "qaWorkerRunning";

let qaWorkerRunning = false;
let processedInCurrentChat = 0;

function sendWorkerProgress(payload: Record<string, unknown>) {
  chrome.runtime.sendMessage({ type: "QA_WORKER_PROGRESS", ...payload }).catch(() => {});
}

/** Sticky ChatGPT UI after a long chat — open a new chat and retry (same as resume worker). */
function isStickyChatError(message: string): boolean {
  return /CHATGPT_STUCK|still generating|Prompt input not found|Unable to set prompt|Could not insert|Send button not|did not start generating|stacked questions|leftover text|message channel closed|timed out|frame response/i.test(
    message
  );
}

async function clearSessionBComposer(tabId: number): Promise<void> {
  try {
    await sendTabMessage<{ ok?: boolean }>(
      tabId,
      { action: "chatgptClearComposer" },
      { slot: "bidqa", retries: 1, injectOnFail: false }
    );
  } catch {
    // Best-effort — next submit also clears before inject.
  }
}

export function isQaWorkerRunning(): boolean {
  return qaWorkerRunning;
}

export function stopQaWorker(): void {
  qaWorkerRunning = false;
  chrome.storage.local.set({ [QA_WORKER_RUNNING_KEY]: false }).catch(() => {});
  sendWorkerProgress({ phase: "stopped", status: "Stopped" });
}

export async function runQaWorkerLoop(options: {
  initialPrompt?: string;
  batchSize?: number;
  delayBeforePollMs?: number;
  delayAfterDoneMs?: number;
}): Promise<void> {
  if (qaWorkerRunning) return;
  qaWorkerRunning = true;
  processedInCurrentChat = 0;
  await chrome.storage.local.set({ [QA_WORKER_RUNNING_KEY]: true });

  const initialPrompt = options.initialPrompt?.trim() ?? "";
  const batchSize = Math.max(1, options.batchSize ?? 10);
  const delayBeforePoll = Math.max(0, options.delayBeforePollMs ?? 2000);
  const delayAfterDone = Math.max(0, options.delayAfterDoneMs ?? 1200);
  let processedTotal = 0;
  let chatGptTabId: number | null = null;

  sendWorkerProgress({
    phase: "starting",
    status: "Starting Session B ChatGPT worker…",
    processed: processedTotal,
    inChat: 0,
    chatEvery: batchSize,
  });

  try {
    chatGptTabId = await ensureChatGptTabReady(undefined, "bidqa");
    try {
      if (chatGptTabId != null) await activateChatGptFramesTab(chatGptTabId);
    } catch {
      // ignore
    }
    sendWorkerProgress({
      phase: "idle",
      status: `Idle — waiting for next question (new chat every ${batchSize})`,
      processed: processedTotal,
      inChat: 0,
      chatEvery: batchSize,
    });

    while (qaWorkerRunning) {
      let next;
      try {
        next = await fetchNextQaJob();
      } catch (err) {
        sendWorkerProgress({
          phase: "idle",
          status: err instanceof Error ? err.message : "Poll failed",
          processed: processedTotal,
        });
        await new Promise((resolve) => setTimeout(resolve, 3000));
        continue;
      }

      if (!next.job) {
        sendWorkerProgress({
          phase: "idle",
          status:
            next.remaining > 0
              ? `Idle — ${next.remaining} queued but none claimable yet…`
              : "Idle — waiting for next question…",
          processed: processedTotal,
          remaining: next.remaining,
          currentJobId: "",
        });
        await new Promise((resolve) => setTimeout(resolve, 2000));
        continue;
      }

      const job = next.job;
      sendWorkerProgress({
        phase: "claimed",
        status: `Claimed: ${job.questionLabel.slice(0, 80)}`,
        processed: processedTotal,
        currentJobId: job.id,
        remaining: next.remaining,
      });

      try {
        chatGptTabId = await ensureChatGptTabReady(chatGptTabId ?? undefined, "bidqa");

        const openNewChat = async (status: string) => {
          sendWorkerProgress({
            phase: "processing",
            status,
            processed: processedTotal,
            inChat: 0,
            chatEvery: batchSize,
            lastError: "",
            currentJobId: job.id,
          });
          chatGptTabId = await ensureChatGptTabReady(chatGptTabId ?? undefined, "bidqa");
          await clearSessionBComposer(chatGptTabId);
          const onChatProgress = (msg: { type?: string; status?: string }) => {
            if (msg?.type === "RESUME_CHATGPT_PROGRESS" && typeof msg.status === "string") {
              sendWorkerProgress({
                phase: "processing",
                status: msg.status,
                processed: processedTotal,
                currentJobId: job.id,
                inChat: 0,
                chatEvery: batchSize,
              });
            }
          };
          chrome.runtime.onMessage.addListener(onChatProgress as never);
          try {
            const newChatRes = await sendTabMessage<{ ok?: boolean; error?: string }>(
              chatGptTabId,
              {
                action: "chatgptNewChat",
                initialPrompt,
                delayMsAfterCreate: 1500,
                timeoutMs: 180000,
              },
              { slot: "bidqa" }
            );
            if (!newChatRes.ok) {
              throw new Error(String(newChatRes.error || "Failed to create new chat"));
            }
          } finally {
            chrome.runtime.onMessage.removeListener(onChatProgress as never);
          }
          processedInCurrentChat = 0;
          chatGptTabId = await ensureChatGptTabReady(chatGptTabId, "bidqa");
        };

        if (processedInCurrentChat === 0 || processedInCurrentChat >= batchSize) {
          await openNewChat(`New Session B chat (every ${batchSize} applies)…`);
        } else {
          // Same chat: wipe any leftover unsent composer text before this question.
          sendWorkerProgress({
            phase: "processing",
            status: "Preparing Session B composer…",
            processed: processedTotal,
            currentJobId: job.id,
            inChat: processedInCurrentChat,
            chatEvery: batchSize,
          });
          await clearSessionBComposer(chatGptTabId);
        }

        const submitPrompt = async () => {
          sendWorkerProgress({
            phase: "processing",
            status: `Pasting question into Session B (${job.prompt.length} chars)…`,
            processed: processedTotal,
            currentJobId: job.id,
            inChat: processedInCurrentChat,
            chatEvery: batchSize,
          });
          const onChatProgress = (msg: { type?: string; status?: string }) => {
            if (msg?.type === "RESUME_CHATGPT_PROGRESS" && typeof msg.status === "string") {
              sendWorkerProgress({
                phase: "processing",
                status: msg.status,
                processed: processedTotal,
                currentJobId: job.id,
                inChat: processedInCurrentChat,
                chatEvery: batchSize,
              });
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
              chatGptTabId!,
              {
                action: "chatgptSubmitPrompt",
                prompt: job.prompt,
                delayMsBeforePoll: delayBeforePoll,
                delayMsAfterDone: delayAfterDone,
                timeoutMs: 600000,
              },
              { slot: "bidqa" }
            );
          } finally {
            chrome.runtime.onMessage.removeListener(onChatProgress as never);
          }
        };

        let submitRes = await submitPrompt();
        if (!submitRes.ok && isStickyChatError(submitRes.error || "")) {
          // Recoverable — do not surface as a side-panel error; new chat + retry.
          await openNewChat(
            "Session B stuck — opening new chat and retrying same question…"
          );
          submitRes = await submitPrompt();
        }

        if (!submitRes.ok) {
          throw new Error(String(submitRes.error || "Failed to submit prompt"));
        }

        const raw = String(submitRes.raw || submitRes.code || "").trim();
        if (!raw) {
          throw new Error("ChatGPT returned an empty answer");
        }

        sendWorkerProgress({
          phase: "processing",
          status: "Parsing ChatGPT answer…",
          processed: processedTotal,
          currentJobId: job.id,
        });

        console.log("[HereX Worker] GPT answer received", {
          jobId: job.id,
          question: job.questionLabel,
          company: (job.context as Record<string, unknown> | null)?.company || "",
          platform: (job.context as Record<string, unknown> | null)?.platform || "",
          batch: Boolean(
            job.context &&
              typeof job.context === "object" &&
              (job.context as Record<string, unknown>).batch === true
          ),
          rawLength: raw.length,
          raw,
        });

        let answer = "";
        const isBatch =
          job.context &&
          typeof job.context === "object" &&
          (job.context as Record<string, unknown>).batch === true;
        if (isBatch) {
          const ctx = job.context as Record<string, unknown> | null;
          const questionLabels = Array.isArray(ctx?.questionLabels)
            ? (ctx!.questionLabels as string[])
            : undefined;
          const questionIds = Array.isArray(ctx?.questionIds)
            ? (ctx!.questionIds as string[])
            : questionLabels;

          const refusal = extractGptBatchRefusalMessage(raw);
          if (refusal && !looksLikeBatchJson(raw)) {
            throw new Error(
              /length|unable to provide|too long/i.test(refusal)
                ? `ChatGPT hit response length limit (reload extension for smaller Paylocity batches). ${refusal.slice(0, 160)}`
                : refusal
            );
          }

          const batchAnswers = parseBatchQaJsonResponse(raw, { questionLabels });
          const pendingForIds = (questionIds ?? []).map((id) => ({
            label: String(id),
            inputName: String(id),
          }));
          const leverAnswers =
            pendingForIds.length > 0
              ? parseLeverBatchQaJsonResponse(raw, pendingForIds)
              : {};
          const mergedCount =
            Object.keys(batchAnswers).filter((k) => k.toLowerCase() !== "error").length +
            Object.keys(leverAnswers).filter((k) => k.toLowerCase() !== "error").length;

          console.log("[HereX Worker] GPT batch parsed", {
            jobId: job.id,
            company: (ctx?.company as string) || "",
            platform: (ctx?.platform as string) || "",
            questionCount: questionLabels?.length ?? 0,
            rawLength: raw.length,
            parsedKeyCount: Object.keys(batchAnswers).length,
            leverKeyCount: Object.keys(leverAnswers).length,
            mergedCount,
            parsedAnswers: { ...batchAnswers, ...leverAnswers },
          });

          // Accept compact {id,answer} arrays even when label-keyed parse is empty.
          if (mergedCount === 0 && !looksLikeBatchJson(raw)) {
            throw new Error("ChatGPT batch JSON missing question answers");
          }
          answer = raw;
        } else {
          answer = parseSingleQaJsonResponse(raw, job.questionLabel);
          if (!answer) {
            const batchAnswers = parseBatchQaJsonResponse(raw);
            const key = normalizeQuestionKey(job.questionLabel);
            answer =
              batchAnswers[key] ||
              batchAnswers[job.questionLabel.toLowerCase()] ||
              Object.values(batchAnswers)[0] ||
              raw;
          }
          console.log("[HereX Worker] GPT single answer parsed", {
            jobId: job.id,
            question: job.questionLabel,
            answer,
          });
        }

        if (!answer.trim() && raw.trim()) {
          answer = raw;
        }

        if (!answer.trim()) {
          throw new Error("ChatGPT returned an empty answer");
        }

        sendWorkerProgress({
          phase: "processing",
          status: "Saving answer…",
          processed: processedTotal,
          currentJobId: job.id,
        });
        await submitQaAnswer(job.id, answer.trim(), raw);
        processedInCurrentChat += 1;
        processedTotal += 1;
        await clearSessionBComposer(chatGptTabId);
        sendWorkerProgress({
          phase: "idle",
          status: `Answered · chat ${processedInCurrentChat}/${batchSize} · total ${processedTotal} — waiting for next…`,
          processed: processedTotal,
          inChat: processedInCurrentChat,
          chatEvery: batchSize,
          lastAnswer: answer.trim(),
          lastAnswerPreview: answer.slice(0, 400),
          lastError: "",
          currentJobId: "",
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Worker item failed";
        if (isConnectionError(err)) {
          chatGptTabId = null;
        }
        // Sticky chat: force a fresh chat on the next job instead of failing forever.
        if (isStickyChatError(message)) {
          processedInCurrentChat = batchSize;
        }
        if (chatGptTabId != null) {
          await clearSessionBComposer(chatGptTabId);
        }
        try {
          await failQaJob(job.id, message);
        } catch {
          // ignore secondary failure
        }
        sendWorkerProgress({
          phase: "idle",
          status: isStickyChatError(message)
            ? "Session B stuck — will open a new chat on next question"
            : `Failed one question: ${message}`,
          processed: processedTotal,
          inChat: processedInCurrentChat,
          chatEvery: batchSize,
          // Only keep hard failures in the red error line; sticky is recoverable noise.
          lastError: isStickyChatError(message) ? "" : message,
          currentJobId: "",
        });
      }
    }
  } catch (err) {
    sendWorkerProgress({
      phase: "error",
      status: err instanceof Error ? err.message : "Worker failed",
      processed: processedTotal,
    });
  } finally {
    qaWorkerRunning = false;
    await chrome.storage.local.set({ [QA_WORKER_RUNNING_KEY]: false });
    sendWorkerProgress({ phase: "stopped", status: "Worker stopped", processed: processedTotal });
  }
}
