import { runQaWorkerLoop, stopQaWorker, isQaWorkerRunning } from "./background-qa-worker";
import { isBidBatchRunning, runBidBatch, runSingleBidJob, stopBidBatch } from "./background-bid";
import { fetchGreenhouseVerificationCode } from "./bid/shared/api";
import { clickRecaptchaAnchorCheckbox } from "./tab-messaging";
import {
  getBidDashboardStatus,
  getJobRightStatus,
  getResumeStatus,
  noteBidProgress,
  refreshJobRightStatusFromRunner,
  resetJobRightRun,
  runResumeWorker,
  startDashboardBid,
  startJobRightRun,
  stopDashboardBid,
  stopJobRightRun,
  stopResumeWorker,
  isResumeWorkerRunning,
} from "./dashboard-workers";
import { runnerFetch, runnerHealth } from "./jobright-runner-client";
import { getJobRightDuplicatePolicy } from "./jobright-duplicate-policy";

function openSidePanel(windowId: number) {
  chrome.sidePanel.open({ windowId }).catch(() => {});
}

async function currentSessionRole(): Promise<string> {
  const stored = await chrome.storage.local.get([
    "resumeAppBaseUrl",
    "herexExtensionSessionToken",
  ]);
  const base = String(stored.resumeAppBaseUrl || "http://localhost:3000").replace(/\/$/, "");
  try {
    const origin = new URL(base).origin;
    const cookies = await chrome.cookies.getAll({ url: origin });
    const sessionCookie = cookies.find(
      (c) =>
        c.name === "next-auth.session-token" ||
        c.name === "__Secure-next-auth.session-token"
    );
    const headers: Record<string, string> = {};
    if (sessionCookie) headers.Cookie = `${sessionCookie.name}=${sessionCookie.value}`;
    if (typeof stored.herexExtensionSessionToken === "string" && stored.herexExtensionSessionToken) {
      headers.Authorization = `Bearer ${stored.herexExtensionSessionToken}`;
    }
    const res = await fetch(`${base}/api/extension/me`, {
      headers,
      credentials: "include",
    });
    if (!res.ok) return "";
    const data = (await res.json()) as { role?: string };
    return typeof data.role === "string" ? data.role : "";
  } catch {
    return "";
  }
}

function openWorkflowDashboard() {
  void currentSessionRole().then((role) => {
    if (role === "bidder") return;
    const url = chrome.runtime.getURL("dashboard.html");
    chrome.tabs.query({ url: `${url}*` }, (tabs) => {
      if (tabs[0]?.id != null) {
        chrome.tabs.update(tabs[0].id, { active: true });
        if (tabs[0].windowId != null) {
          chrome.windows.update(tabs[0].windowId, { focused: true });
        }
        return;
      }
      chrome.tabs.create({ url, active: true });
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setOptions({ enabled: true, path: "sidepanel.html" }).catch(() => {});
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: false })
    .catch(() => {});
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "openSidePanel",
      title: "Open HereX side panel",
      contexts: ["all"],
    });
    chrome.contextMenus.create({
      id: "openWorkflowDashboard",
      title: "Open HereX dashboard",
      contexts: ["all"],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "openSidePanel" && tab?.windowId != null) {
    openSidePanel(tab.windowId);
  }
  if (info.menuItemId === "openWorkflowDashboard") {
    openWorkflowDashboard();
  }
});

chrome.action.onClicked.addListener(() => {
  openWorkflowDashboard();
});

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: false })
  .catch(() => {});
chrome.sidePanel.setOptions({ enabled: true, path: "sidepanel.html" }).catch(() => {});

function getVisibleSelectionText(): string {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return "";
  const range = sel.getRangeAt(0);
  if (range.collapsed) return "";

  function isElementVisible(el: Element): boolean {
    const style = window.getComputedStyle(el);
    if (style.display === "none") return false;
    if (style.visibility === "hidden" || style.visibility === "collapse") return false;
    if (parseFloat(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    const parent = el.parentElement;
    return !parent || isElementVisible(parent);
  }

  function getTextNodeText(node: Node, start: number, end: number): string {
    const text = (node.textContent || "").slice(start, end);
    return text;
  }

  const startContainer = range.startContainer;
  const endContainer = range.endContainer;
  const startOffset = range.startOffset;
  const endOffset = range.endOffset;

  let result = "";

  function acceptTextNode(node: Node, start: number, end: number) {
    if (node.nodeType !== Node.TEXT_NODE) return;
    const parent = node.parentElement;
    if (!parent || !isElementVisible(parent)) return;
    result += getTextNodeText(node, start, end);
  }

  if (startContainer === endContainer) {
    if (startContainer.nodeType === Node.TEXT_NODE) {
      acceptTextNode(startContainer, startOffset, endOffset);
    }
    return result.trim();
  }

  const walker = document.createTreeWalker(
    range.commonAncestorContainer,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent || !isElementVisible(parent)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    }
  );
  walker.currentNode = startContainer;

  if (startContainer.nodeType === Node.TEXT_NODE) {
    acceptTextNode(startContainer, startOffset, (startContainer.textContent || "").length);
    if (startContainer === endContainer) return result.trim();
  }

  let current: Node | null = walker.nextNode();
  while (current) {
    if (current === endContainer) {
      if (endContainer.nodeType === Node.TEXT_NODE) {
        acceptTextNode(endContainer, 0, endOffset);
      }
      break;
    }
    if (current.nodeType === Node.TEXT_NODE) {
      const parent = current.parentElement;
      if (parent && isElementVisible(parent)) {
        result += current.textContent || "";
      }
    }
    current = walker.nextNode();
  }
  return result.trim();
}

chrome.commands.onCommand.addListener((command: string) => {
  if (command === "set-link") {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const url = tabs[0]?.url ?? "";
      chrome.storage.local.set({ pendingLink: url });
      chrome.runtime.sendMessage({ type: "PENDING_FIELD", field: "link", value: url }).catch(() => {});
    });
    return;
  }
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tabId = tabs[0]?.id;
    if (tabId == null) return;
    chrome.scripting.executeScript(
      {
        target: { tabId },
        func: getVisibleSelectionText,
      },
      (results) => {
        const selection = results?.[0]?.result ?? "";
        const key =
          command === "set-company"
            ? "pendingCompany"
            : command === "set-title"
              ? "pendingTitle"
              : command === "set-description"
                ? "pendingDescription"
                : null;
        if (key) {
          chrome.storage.local.set({ [key]: selection });
          chrome.runtime.sendMessage({ type: "PENDING_FIELD", field: key.replace("pending", "").toLowerCase(), value: selection }).catch(() => {});
        }
      }
    );
  });
});

// Bulk job extraction handler

async function markJobAppliedOnTab(tabId: number): Promise<void> {
  try {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await chrome.tabs.sendMessage(tabId, { action: "markJobApplied" });
  } catch (err) {
    console.warn("[Bulk] Failed to mark job as applied:", err);
  }
}

function isLinkedInJob(applicationUrl: string, jobPageUrl: string): boolean {
  return /linkedin\.com/i.test(applicationUrl) || /linkedin\.com/i.test(jobPageUrl);
}

function isPersonioJob(applicationUrl: string, jobPageUrl: string): boolean {
  return (
    /personio\.(de|com)\b/i.test(applicationUrl) ||
    /personio\.(de|com)\b/i.test(jobPageUrl)
  );
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "BID_PROGRESS" && msg.progress) {
    noteBidProgress(msg.progress as Record<string, unknown>);
  }

  if (msg.action === "jobRightStatus") {
    void refreshJobRightStatusFromRunner()
      .then((run) => sendResponse({ ok: true, run }))
      .catch(() => sendResponse({ ok: true, ...getJobRightStatus() }));
    return true;
  }
  if (msg.action === "jobRightRunnerHealth") {
    void runnerHealth().then((h) =>
      sendResponse({
        ok: h.ok,
        error: h.error,
        herexAuthOk: h.herexAuthOk,
        herexAuthError: h.herexAuthError,
        mindungAuthOk: h.herexAuthOk ?? h.mindungAuthOk,
        mindungAuthError: h.herexAuthError ?? h.mindungAuthError,
      })
    );
    return true;
  }
  if (msg.action === "jobRightListSessions") {
    void runnerFetch<{
      sessions?: Array<{
        profileId: string;
        profileName?: string;
        savedAt?: string;
        cookieCount?: number;
        connectInProgress?: boolean;
      }>;
    }>("/api/sessions")
      .then((data) => sendResponse({ ok: true, sessions: data.sessions || [] }))
      .catch((err: unknown) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "List sessions failed",
        })
      );
    return true;
  }
  if (msg.action === "jobRightConnect") {
    const profileId = typeof msg.profileId === "string" ? msg.profileId : "";
    const profileName = typeof msg.profileName === "string" ? msg.profileName : "";
    void runnerFetch("/api/connect/start", {
      method: "POST",
      body: JSON.stringify({ profileId, profileName }),
    })
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((err: unknown) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Connect failed",
        })
      );
    return true;
  }
  if (msg.action === "jobRightSaveSession") {
    const profileId = typeof msg.profileId === "string" ? msg.profileId : "";
    const profileName = typeof msg.profileName === "string" ? msg.profileName : "";
    void runnerFetch<{ ok?: boolean; cookieCount?: number }>("/api/connect/save", {
      method: "POST",
      body: JSON.stringify({ profileId, profileName }),
    })
      .then((result) =>
        sendResponse({
          ok: true,
          session: {
            profileId,
            profileName,
            savedAt: new Date().toISOString(),
            cookieCount: result.cookieCount || 1,
          },
          ...result,
        })
      )
      .catch((err: unknown) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Save session failed",
        })
      );
    return true;
  }
  if (msg.action === "jobRightForgetSession") {
    const profileId = typeof msg.profileId === "string" ? msg.profileId : "";
    void runnerFetch(`/api/sessions/${encodeURIComponent(profileId)}`, {
      method: "DELETE",
    })
      .then(() => sendResponse({ ok: true }))
      .catch((err: unknown) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Forget session failed",
        })
      );
    return true;
  }
  if (msg.action === "jobRightCancelConnect") {
    const profileId = typeof msg.profileId === "string" ? msg.profileId : "";
    void runnerFetch("/api/connect/cancel", {
      method: "POST",
      body: JSON.stringify({ profileId }),
    })
      .then(() => sendResponse({ ok: true }))
      .catch((err: unknown) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Cancel failed",
        })
      );
    return true;
  }
  if (msg.action === "startJobRightRun") {
    const jobs = Array.isArray(msg.jobs) ? msg.jobs : [];
    void startJobRightRun(jobs)
      .then(() => sendResponse({ ok: true, started: true }))
      .catch((err: unknown) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Start failed",
        })
      );
    return true;
  }
  if (msg.action === "stopJobRightRun") {
    void stopJobRightRun()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.action === "resetJobRightRun") {
    void resetJobRightRun()
      .then(() => sendResponse({ ok: true, ...getJobRightStatus() }))
      .catch(() => sendResponse({ ok: true, ...getJobRightStatus() }));
    return true;
  }

  if (msg.action === "resumeStatus") {
    sendResponse({ ok: true, ...getResumeStatus() });
    return false;
  }
  if (msg.action === "startResumeWorker") {
    if (isResumeWorkerRunning()) {
      sendResponse({ ok: false, error: "Resume worker already running" });
      return false;
    }
    const mode = msg.mode === "update" ? "update" : "generate";
    const initialPrompt = typeof msg.initialPrompt === "string" ? msg.initialPrompt.trim() : "";
    if (!initialPrompt) {
      sendResponse({ ok: false, error: "initialPrompt required" });
      return false;
    }
    runResumeWorker({
      mode,
      initialPrompt,
      newChatEvery: Math.max(1, Number(msg.newChatEvery) || 10),
      delayMsBeforePoll: Math.max(0, Number(msg.delayMsBeforePoll) || 2000),
      delayMsBetweenJobs: Math.max(0, Number(msg.delayMsBetweenJobs) || 1200),
      routeToAuto: false,
      autoPlatforms: [],
    }).catch(() => {});
    sendResponse({ ok: true, started: true });
    return false;
  }
  if (msg.action === "stopResumeWorker") {
    void stopResumeWorker()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.action === "bidDashboardStatus") {
    sendResponse({ ok: true, ...getBidDashboardStatus() });
    return false;
  }
  if (msg.action === "startDashboardBid") {
    startDashboardBid({
      runFolder: typeof msg.runFolder === "string" ? msg.runFolder : "queue",
      autoSubmit: msg.autoSubmit === true,
      useChatGpt: msg.useChatGpt !== false,
      promptConditions:
        typeof msg.promptConditions === "string" ? msg.promptConditions : undefined,
    }).catch(() => {});
    sendResponse({ ok: true, started: true });
    return false;
  }
  if (msg.action === "stopDashboardBid") {
    stopDashboardBid();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.action === "ensureDriveBridge") {
    // No-op: runner bridge removed; extension is stand-alone.
    sendResponse({ ok: true });
    return false;
  }

  if (msg.action === "startChatGptWorker") {
    if (isQaWorkerRunning()) {
      // Idempotent: worker is already listening — not an error.
      sendResponse({ ok: true, started: false, alreadyRunning: true });
      return false;
    }
    runQaWorkerLoop({
      initialPrompt: typeof msg.initialPrompt === "string" ? msg.initialPrompt : "",
      batchSize: Number.parseInt(String(msg.batchSize ?? 10), 10) || 10,
      delayBeforePollMs: Number.parseInt(String(msg.delayBeforePollMs ?? 2000), 10) || 2000,
      delayAfterDoneMs: Number.parseInt(String(msg.delayAfterDoneMs ?? 1200), 10) || 1200,
    }).catch((err) => {
      chrome.runtime.sendMessage({
        type: "QA_WORKER_PROGRESS",
        phase: "error",
        status: err instanceof Error ? err.message : "Worker failed",
      }).catch(() => {});
    });
    sendResponse({ ok: true, started: true });
    return false;
  }

  if (msg.action === "qaWorkerStatus") {
    sendResponse({
      ok: true,
      running: isQaWorkerRunning(),
      phase: isQaWorkerRunning() ? "running" : "stopped",
    });
    return false;
  }

  if (msg.action === "stopChatGptWorker") {
    stopQaWorker();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.action === "readPageWorldCodeMirror") {
    const tabId = sender.tab?.id;
    const frameId = sender.frameId;
    if (tabId == null) {
      sendResponse({ ok: false, text: "" });
      return false;
    }
    const target: chrome.scripting.InjectionTarget = {
      tabId,
      ...(typeof frameId === "number" ? { frameIds: [frameId] } : {}),
    };
    void (async () => {
      try {
        await chrome.scripting.executeScript({
          target,
          world: "MAIN",
          files: ["chatgpt-cm-reader.js"],
        });
        const results = await chrome.scripting.executeScript({
          target,
          world: "MAIN",
          func: () => {
            const w = window as Window & {
              __herexReadCodeMirror?: () => string;
              __herexScrollAndReadCodeMirror?: () => string;
            };
            const direct =
              typeof w.__herexReadCodeMirror === "function" ? w.__herexReadCodeMirror() : "";
            if (direct && direct.length >= 500) return direct;
            const scrolled =
              typeof w.__herexScrollAndReadCodeMirror === "function"
                ? w.__herexScrollAndReadCodeMirror()
                : "";
            return scrolled.length > direct.length ? scrolled : direct;
          },
        });
        sendResponse({ ok: true, text: String(results?.[0]?.result || "") });
      } catch (err) {
        sendResponse({
          ok: false,
          text: "",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return true;
  }

  if (msg.action === "copyPageWorldAssistantJson") {
    const tabId = sender.tab?.id;
    const frameId = sender.frameId;
    if (tabId == null) {
      sendResponse({ ok: false, text: "" });
      return false;
    }
    const target: chrome.scripting.InjectionTarget = {
      tabId,
      ...(typeof frameId === "number" ? { frameIds: [frameId] } : {}),
    };
    void (async () => {
      try {
        await chrome.scripting.executeScript({
          target,
          world: "MAIN",
          files: ["chatgpt-cm-reader.js"],
        });
        const results = await chrome.scripting.executeScript({
          target,
          world: "MAIN",
          func: async () => {
            const w = window as Window & {
              __herexCopyAssistantJson?: () => Promise<string> | string;
            };
            if (typeof w.__herexCopyAssistantJson !== "function") return "";
            return String((await w.__herexCopyAssistantJson()) || "");
          },
        });
        sendResponse({ ok: true, text: String(results?.[0]?.result || "") });
      } catch (err) {
        sendResponse({
          ok: false,
          text: "",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return true;
  }

  if (msg.action === "startSingleBidJob") {
    if (isBidBatchRunning()) {
      sendResponse({ ok: false, error: "Bid job already running" });
      return false;
    }
    const runFolder = typeof msg.runFolder === "string" ? msg.runFolder : undefined;
    const jobIndex = Number.parseInt(String(msg.jobIndex ?? 0), 10) || 0;
    const autoSubmit = msg.autoSubmit === true;
    const useChatGpt = msg.useChatGpt !== false;
    const promptConditions =
      typeof msg.promptConditions === "string" ? msg.promptConditions : undefined;

    runSingleBidJob({
      runFolder,
      jobIndex,
      autoSubmit,
      useChatGpt,
      promptConditions,
      onProgress: (progress) => {
        chrome.runtime.sendMessage({ type: "BID_PROGRESS", progress }).catch(() => {});
      },
    }).catch((err) => {
      chrome.runtime.sendMessage({
        type: "BID_PROGRESS",
        progress: {
          running: false,
          status: "Failed",
          lastError: err instanceof Error ? err.message : "Single bid failed",
          results: [],
          currentIndex: 0,
          total: 0,
          currentJob: null,
        },
      }).catch(() => {});
    });

    sendResponse({ ok: true, started: true });
    return false;
  }

  if (msg.action === "startBidBatch") {
    if (isBidBatchRunning()) {
      sendResponse({ ok: false, error: "Bid batch already running" });
      return false;
    }
    const runFolder = typeof msg.runFolder === "string" ? msg.runFolder : undefined;
    const autoSubmit = msg.autoSubmit === true;
    const useChatGpt = msg.useChatGpt !== false;
    const promptConditions =
      typeof msg.promptConditions === "string" ? msg.promptConditions : undefined;

    runBidBatch({
      runFolder,
      autoSubmit,
      useChatGpt,
      promptConditions,
      onProgress: (state) => {
        chrome.runtime.sendMessage({ type: "BID_PROGRESS", progress: state }).catch(() => {});
      },
    }).catch((err) => {
      chrome.runtime.sendMessage({
        type: "BID_PROGRESS",
        progress: {
          running: false,
          status: "Failed",
          lastError: err instanceof Error ? err.message : "Bid batch failed",
          results: [],
          currentIndex: 0,
          total: 0,
          currentJob: null,
        },
      }).catch(() => {});
    });

    sendResponse({ ok: true, started: true });
    return false;
  }

  if (msg.action === "stopBidBatch") {
    stopBidBatch();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.action === "fetchGreenhouseVerificationCode") {
    void (async () => {
      try {
        const email = typeof msg.email === "string" ? msg.email.trim() : "";
        const requestedAfter = typeof msg.requestedAfter === "string" ? msg.requestedAfter : "";
        const profileId = typeof msg.profileId === "string" ? msg.profileId : undefined;
        const companyName = typeof msg.companyName === "string" ? msg.companyName : undefined;
        if (!email || !requestedAfter) {
          sendResponse({ ok: false, error: "Missing email or requestedAfter" });
          return;
        }
        const code = await fetchGreenhouseVerificationCode(
          email,
          requestedAfter,
          profileId,
          companyName
        );
        sendResponse({ ok: true, code });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : "Failed to fetch Greenhouse verification code",
        });
      }
    })();
    return true;
  }

  if (msg.action === "clickRecaptchaAnchor") {
    const tabId = sender.tab?.id;
    if (tabId == null) {
      sendResponse({ ok: false });
      return false;
    }
    void clickRecaptchaAnchorCheckbox(tabId)
      .then((ok) => sendResponse({ ok }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg.action === "startBulkJobExtraction") {
    (async () => {
      try {
        const { maxJobs = 10, templateId, baseUrl, delayBetweenJobsMs, profileId } = msg;
        const selectedProfileId =
          typeof profileId === "string" ? profileId.trim() : "";
        if (!selectedProfileId) {
          sendResponse({ ok: false, error: "Select a profile before bulk save." });
          return;
        }
        const targetSaves = Math.max(1, Math.min(100, Number.parseInt(String(maxJobs), 10) || 10));
        // Same place as the old fixed 1000ms pause — only the duration is configurable.
        const parsedDelay = Number(delayBetweenJobsMs);
        const betweenJobsMs = Number.isFinite(parsedDelay) && parsedDelay >= 0
          ? Math.min(60_000, Math.round(parsedDelay))
          : 1000;
        const MAX_PROCESSED_ATTEMPTS = 300;
        const MAX_COLLECT_CYCLES = 25;
        const COLLECT_BATCH_SIZE = 25;

        // Step 1: Find or create tab for /jobs/recommend
        let jobListTab = await chrome.tabs.query({ url: "*://jobright.ai/jobs/*" });
        if (jobListTab.length === 0) {
          const newTab = await chrome.tabs.create({ 
            url: "https://jobright.ai/jobs/recommend",
            active: false 
          });
          await new Promise(resolve => setTimeout(resolve, 3000));
          jobListTab = [newTab];
        }
        
        const listTabId = jobListTab[0]?.id;
        if (!listTabId) throw new Error("Could not create job list tab");

        // Inject content script if needed
        try {
          await chrome.tabs.sendMessage(listTabId, { action: "chatgptPing" });
        } catch {
          await chrome.scripting.executeScript({
            target: { tabId: listTabId },
            files: ["content.js"],
          });
        }

        const results: {
          success: boolean;
          company?: string;
          title?: string;
          error?: string;
          duplicate?: boolean;
          linkedin?: boolean;
          personio?: boolean;
          skippedNoMatch?: boolean;
          savedCount?: number;
        }[] = [];
        const attemptedUrls = new Set<string>();
        const urlQueue: string[] = [];
        let processed = 0;
        let successCount = 0;
        let skippedDuplicates = 0;
        let skippedLinkedIn = 0;
        let skippedPersonio = 0;
        let skippedNoMatch = 0;
        let collectCycles = 0;
        let extractTabId: number | null = null;
        let stopReason = "no_more_jobs";

        const sendProgress = (phase: string, status: string) => {
          chrome.runtime.sendMessage({
            type: "BULK_PROGRESS",
            phase,
            target: targetSaves,
            total: targetSaves,
            processed,
            success: successCount,
            skipped: skippedDuplicates,
            skippedLinkedIn,
            skippedPersonio,
            skippedNoMatch,
            status,
          }).catch(() => {});
        };

        sendProgress(
          "starting",
          `Saving until ${targetSaves} jobs are stored for the selected profile (role must match)...`
        );

        const collectMoreJobUrls = async (): Promise<boolean> => {
          collectCycles++;
          if (collectCycles > MAX_COLLECT_CYCLES) {
            stopReason = "collect_limit";
            return false;
          }

          sendProgress(
            "collecting",
            `Collecting more jobs (cycle ${collectCycles}, saved ${successCount}/${targetSaves})...`
          );

          const collectRes = await chrome.tabs.sendMessage(listTabId, {
            action: "collectJobUrls",
            maxJobs: COLLECT_BATCH_SIZE,
            excludeUrls: Array.from(attemptedUrls),
          });

          if (!collectRes?.ok || !Array.isArray(collectRes.jobUrls)) {
            if (collectCycles === 1) {
              throw new Error("Failed to collect job URLs");
            }
            stopReason = "collect_failed";
            return false;
          }

          let added = 0;
          for (const url of collectRes.jobUrls as string[]) {
            const trimmed = String(url).trim();
            if (!trimmed || attemptedUrls.has(trimmed) || urlQueue.includes(trimmed)) continue;
            urlQueue.push(trimmed);
            added++;
          }

          if (added === 0) {
            stopReason = "no_more_jobs";
            return false;
          }

          return true;
        };

        while (successCount < targetSaves && processed < MAX_PROCESSED_ATTEMPTS) {
          if ((globalThis as { __herexBulkStop?: boolean }).__herexBulkStop) {
            stopReason = "stopped";
            break;
          }
          if (urlQueue.length === 0) {
            const foundMore = await collectMoreJobUrls();
            if (!foundMore) break;
          }

          const jobUrl = urlQueue.shift();
          if (!jobUrl || attemptedUrls.has(jobUrl)) continue;
          attemptedUrls.add(jobUrl);

          try {
            if (extractTabId == null) {
              const extractTab = await chrome.tabs.create({ url: jobUrl, active: false });
              if (!extractTab.id) throw new Error("Could not create extraction tab");
              extractTabId = extractTab.id;
            } else {
              await chrome.tabs.update(extractTabId, { url: jobUrl });
            }

            await new Promise((resolve) => setTimeout(resolve, 2000));

            try {
              await chrome.tabs.sendMessage(extractTabId, { action: "chatgptPing" });
            } catch {
              await chrome.scripting.executeScript({
                target: { tabId: extractTabId },
                files: ["content.js"],
              });
              await new Promise((resolve) => setTimeout(resolve, 500));
            }

            const jobData = await chrome.tabs.sendMessage(extractTabId, {
              action: "extractAutoFillJob",
            });

            const applicationUrl = String(jobData?.link || jobUrl).trim();
            const linkedInJob = isLinkedInJob(applicationUrl, jobUrl);
            const personioJob = isPersonioJob(applicationUrl, jobUrl);

            if (linkedInJob) {
              skippedLinkedIn++;
              results.push({
                success: false,
                company: jobData?.company,
                title: jobData?.title,
                error: "Skipped LinkedIn job",
                linkedin: true,
              });
            } else if (personioJob) {
              skippedPersonio++;
              results.push({
                success: false,
                company: jobData?.company,
                title: jobData?.title,
                error: "Skipped Personio job (Germany/EU)",
                personio: true,
              });
            } else if (jobData?.ok) {
              const duplicatePolicy = await getJobRightDuplicatePolicy();
              const response = await fetch(`${baseUrl}/api/extension/store`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                },
                credentials: "include",
                body: JSON.stringify({
                  company: jobData.company?.trim() || "",
                  title: jobData.title?.trim() || "",
                  jd: jobData.description?.trim() || "",
                  link: applicationUrl,
                  salary: jobData.salary?.trim() || "",
                  about: "",
                  profileId: selectedProfileId,
                  matchProfiles: true,
                  templateId: templateId || undefined,
                  skipGoogleSheet: true,
                  duplicateNever: duplicatePolicy.duplicateNever,
                  duplicateGraceMonths: duplicatePolicy.duplicateGraceMonths,
                }),
              });

              let responseData: {
                ok?: boolean;
                savedCount?: number;
                saved?: unknown[];
                duplicate?: boolean;
                skipped?: boolean;
                reason?: string;
                error?: string;
                detectedRoles?: string[];
              } = {};
              try {
                responseData = await response.json();
              } catch {
                // ignore
              }

              if (response.ok && responseData.ok) {
                // Target count = real JSON files saved (one per matched job for selected profile).
                results.push({
                  success: true,
                  company: jobData.company,
                  title: jobData.title,
                  savedCount: 1,
                });
                successCount += 1;
              } else {
                const errorMsg = responseData.error || "Store failed";
                const isDuplicate =
                  response.status === 409 || responseData.duplicate === true;
                const isNoMatch =
                  responseData.skipped === true &&
                  responseData.reason === "no_savable_profiles";

                if (isDuplicate) {
                  skippedDuplicates++;
                } else if (isNoMatch) {
                  skippedNoMatch++;
                }

                results.push({
                  success: false,
                  company: jobData.company,
                  error: errorMsg,
                  duplicate: isDuplicate,
                  skippedNoMatch: isNoMatch,
                });
              }
            } else {
              results.push({
                success: false,
                error: jobData?.error ? String(jobData.error) : "Extraction failed",
              });
            }
          } catch (err) {
            results.push({
              success: false,
              error: err instanceof Error ? err.message : "Unknown error",
            });
          } finally {
            if (extractTabId != null) {
              await markJobAppliedOnTab(extractTabId);
            }
            processed++;
            sendProgress(
              "extracting",
              `Saved ${successCount}/${targetSaves} · processed ${processed} · ${skippedDuplicates} duplicates · ${skippedLinkedIn} LinkedIn · ${skippedPersonio} Personio`
            );
            await new Promise((resolve) => setTimeout(resolve, betweenJobsMs));
          }
        }

        if (successCount >= targetSaves) {
          stopReason = "target_reached";
        } else if (processed >= MAX_PROCESSED_ATTEMPTS) {
          stopReason = "attempt_limit";
        }

        if (extractTabId != null) {
          await chrome.tabs.remove(extractTabId);
        }

        const completeStatus =
          stopReason === "target_reached"
            ? `Complete! Saved ${successCount}/${targetSaves} after processing ${processed} jobs (${skippedDuplicates} duplicates, ${skippedLinkedIn} LinkedIn, ${skippedPersonio} Personio skipped).`
            : stopReason === "no_more_jobs"
            ? `No more new jobs found. Saved ${successCount}/${targetSaves} after processing ${processed} jobs (${skippedDuplicates} duplicates, ${skippedLinkedIn} LinkedIn, ${skippedPersonio} Personio skipped).`
            : stopReason === "attempt_limit"
            ? `Stopped at safety limit (${MAX_PROCESSED_ATTEMPTS} processed). Saved ${successCount}/${targetSaves}.`
            : `Stopped. Saved ${successCount}/${targetSaves} after processing ${processed} jobs.`;

        chrome.runtime.sendMessage({
          type: "BULK_PROGRESS",
          phase: "complete",
          target: targetSaves,
          total: targetSaves,
          processed,
          success: successCount,
          skipped: skippedDuplicates,
          skippedLinkedIn,
          skippedPersonio,
          skippedNoMatch,
          status: completeStatus,
        }).catch(() => {});

        // Wait 10 seconds, then trigger "Start auto" to work with ChatGPT
        console.log("[Bulk] Waiting 10 seconds before starting auto-run...");
        // await new Promise(resolve => setTimeout(resolve, 10000));
        
        // console.log("[Bulk] Triggering Start auto for ChatGPT automation");
        // chrome.runtime.sendMessage({ type: "START_AUTO_RUN" }).catch(() => {});

        sendResponse({ ok: true, results });
      } catch (err) {
        chrome.runtime.sendMessage({ 
          type: "BULK_PROGRESS", 
          phase: "error",
          status: err instanceof Error ? err.message : "Bulk extraction failed"
        }).catch(() => {});
        sendResponse({ ok: false, error: err instanceof Error ? err.message : "Unknown error" });
      }
    })();
    return true; // Keep message channel open for async response
  }
});
