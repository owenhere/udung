import { useEffect, useState, useCallback, useRef } from "react";
import { getBaseUrl, setBaseUrl, fetchWithAuth, checkAuth, fetchExtensionMe, loginWithCredentials, logoutExtension, getExtensionRole, setExtensionRole, type ExtensionRole } from "../api";
import {
  buildApplicationQuestionPrompt,
  createQaJob,
  waitForQaAnswer,
} from "../qa-api";
import {
  fetchBidJobs,
  resetFailedBidJobsApi,
  type BidJob,
} from "../bid/shared/api";
// import { downloadCoverLetterPdf } from "../coverLetterPdf";

interface Profile {
  _id: string;
  profile?: { info?: { name?: string } };
}

interface Template {
  _id: string;
  name?: string;
}

// interface LastResult {
//   applicationId: string;
//   company: string;
//   templateId: string;
// }

interface CheckResult {
  companyExists: boolean;
  linkExists: boolean;
  profileUsedForCompany: boolean;
  companyExistsInStore?: boolean;
  profileUsedForCompanyInStore?: boolean;
  duplicate?: boolean;
  duplicateInDb?: boolean;
  duplicateInFiles?: boolean;
}

interface AutoNextResponse {
  success: boolean;
  remaining: number;
  data: Record<string, unknown> | null;
  error?: string;
  file?: string | null;
  filename?: string | null;
}

interface AutoUpdateResponse {
  success: boolean;
  error?: string;
  file?: string;
  filename?: string;
}

const SELECTABLE_AUTO_BID_PLATFORMS = [
  "lever",
  "greenhouse",
  "ashby",
  "rippling",
  "workable",
  "jobdiva",
  "applytojob",
  "gem",
] as const;

/** Default checked platforms (lever unchecked → manually unless you enable it). */
const DEFAULT_AUTO_BID_PLATFORMS = [
  "greenhouse",
  "ashby",
  "rippling",
  "workable",
  "jobdiva",
  "applytojob",
  "gem",
] as const;

/** Parse UI delay ms; allows 0 (unlike `n || fallback`). */
function parseDelayMs(value: string, fallback: number): number {
  const n = Number.parseInt(String(value).trim(), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export default function App() {
  const [baseUrl, setBaseUrlState] = useState("");
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
  const [bidderBlocked, setBidderBlocked] = useState(false);
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [profileId, setProfileId] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [company, setCompany] = useState("");
  const [about, setAbout] = useState("");
  const [title, setTitle] = useState("");
  const [jd, setJd] = useState("");
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  // const [loading, setLoading] = useState(false);
  // const [lastResult, setLastResult] = useState<LastResult | null>(null);
  const [companyExists, setCompanyExists] = useState(false);
  const [companyExistsInStore, setCompanyExistsInStore] = useState(false);
  const [linkExists, setLinkExists] = useState(false);
  const [profileUsedForCompany, setProfileUsedForCompany] = useState(false);
  const [profileUsedForCompanyInStore, setProfileUsedForCompanyInStore] = useState(false);
  const [isDuplicateJob, setIsDuplicateJob] = useState(false);
  // const [chatQuestions, setChatQuestions] = useState("");
  // const [chatQAList, setChatQAList] = useState<{ q: string; a: string }[]>([]);
  // const [chatLoading, setChatLoading] = useState(false);
  const [storeLoading, setStoreLoading] = useState(false);
  const [storeSuccess, setStoreSuccess] = useState("");
  const [autoInitialPrompt, setAutoInitialPrompt] = useState("");
  const [autoNextPath, setAutoNextPath] = useState("/api/extension/job-json/next");
  const [autoUpdatePath, setAutoUpdatePath] = useState("/api/extension/job-json/update");
  const [autoBatchSize, setAutoBatchSize] = useState("10");
  const [autoDelayBeforePollMs, setAutoDelayBeforePollMs] = useState("2000");
  const [autoDelayAfterDoneMs, setAutoDelayAfterDoneMs] = useState("1200");
  const [autoRunning, setAutoRunning] = useState(false);
  const [autoProcessed, setAutoProcessed] = useState(0);
  const [autoRemaining, setAutoRemaining] = useState<number | null>(null);
  const [autoStatus, setAutoStatus] = useState("Idle");
  const [autoLastError, setAutoLastError] = useState("");
  const [autoLastCodePreview, setAutoLastCodePreview] = useState("");
  const [autoCurrentJsonPreview, setAutoCurrentJsonPreview] = useState("");
  const [autoChatTabId, setAutoChatTabId] = useState<number | null>(null);
  const [jdNegativeCount, setJdNegativeCount] = useState(0);
  const [jdPositiveCount, setJdPositiveCount] = useState(0);
  const [storedNegativeKeywords, setStoredNegativeKeywords] = useState<string[]>([]);
  const [storedPositiveKeywords, setStoredPositiveKeywords] = useState<string[]>([]);
  const [highlightStatus, setHighlightStatus] = useState("");
  const [pageNegativeCount, setPageNegativeCount] = useState<number | null>(null);
  const [pagePositiveCount, setPagePositiveCount] = useState<number | null>(null);
  const [autoFillStatus, setAutoFillStatus] = useState("");
  const autoRunningRef = useRef(false);
  const [triggerAutoRun, setTriggerAutoRun] = useState(false);

  // Bulk extraction state
  const [bulkRunning, setBulkRunning] = useState(false);
  const [bulkPhase, setBulkPhase] = useState<string>("");
  const [bulkTotal, setBulkTotal] = useState(0);
  const [bulkProcessed, setBulkProcessed] = useState(0);
  const [bulkSuccess, setBulkSuccess] = useState(0);
  const [bulkStatus, setBulkStatus] = useState("Idle");
  const [bulkJobCount, setBulkJobCount] = useState("10");
  /** Seconds to wait after each JobRight job is saved before opening the next URL. */
  const [bulkDelaySeconds, setBulkDelaySeconds] = useState("3");

  // Auto-update state
  const [autoUpdatePrompt, setAutoUpdatePrompt] = useState("");
  const [autoUpdateNextPath, setAutoUpdateNextPath] = useState("/api/extension/job-json/next-for-update");
  const [autoUpdateApplyPath, setAutoUpdateApplyPath] = useState("/api/extension/job-json/apply-updates");
  const [autoUpdateBatchSize, setAutoUpdateBatchSize] = useState("10");
  const [autoUpdateDelayBeforePollMs, setAutoUpdateDelayBeforePollMs] = useState("2000");
  const [autoUpdateDelayAfterDoneMs, setAutoUpdateDelayAfterDoneMs] = useState("1200");
  const [autoUpdateRunning, setAutoUpdateRunning] = useState(false);
  const [autoUpdateProcessed, setAutoUpdateProcessed] = useState(0);
  const [autoUpdateRemaining, setAutoUpdateRemaining] = useState<number | null>(null);
  const [autoUpdateStatus, setAutoUpdateStatus] = useState("Idle");
  const [autoUpdateLastError, setAutoUpdateLastError] = useState("");
  const [autoUpdateLastUpdatesPreview, setAutoUpdateLastUpdatesPreview] = useState("");
  const [autoUpdateCurrentJsonPreview, setAutoUpdateCurrentJsonPreview] = useState("");
  const [autoUpdateChatTabId, setAutoUpdateChatTabId] = useState<number | null>(null);
  const autoUpdateRunningRef = useRef(false);

  const [extensionRole, setExtensionRoleState] = useState<ExtensionRole>("bid");
  const [qaWorkerInitialPrompt, setQaWorkerInitialPrompt] = useState("");
  const [qaWorkerBatchSize, setQaWorkerBatchSize] = useState("10");
  const [qaWorkerDelayBeforePollMs, setQaWorkerDelayBeforePollMs] = useState("2000");
  const [qaWorkerDelayAfterDoneMs, setQaWorkerDelayAfterDoneMs] = useState("1200");
  const [qaWorkerRunning, setQaWorkerRunning] = useState(false);
  const [qaWorkerStatus, setQaWorkerStatus] = useState("Idle");
  const [qaWorkerProcessed, setQaWorkerProcessed] = useState(0);
  const [qaWorkerLastError, setQaWorkerLastError] = useState("");
  const [qaLastAnswer, setQaLastAnswer] = useState("");
  const [qaTestQuestion, setQaTestQuestion] = useState("");
  const [qaTestLoading, setQaTestLoading] = useState(false);
  const [qaTestAnswer, setQaTestAnswer] = useState("");

  const [bidRunFolder, setBidRunFolder] = useState("");
  const [bidAutoSubmit, setBidAutoSubmit] = useState(false);
  const [bidRunning, setBidRunning] = useState(false);
  const [bidStatus, setBidStatus] = useState("Idle");
  const [bidLastError, setBidLastError] = useState("");
  const [bidGptAnswer, setBidGptAnswer] = useState("");
  const [bidPreviewJobs, setBidPreviewJobs] = useState<BidJob[]>([]);
  const [bidFailedCount, setBidFailedCount] = useState(0);
  const [bidFailedSamples, setBidFailedSamples] = useState<string[]>([]);
  const [bidResetting, setBidResetting] = useState(false);
  const [bidResults, setBidResults] = useState<
    Array<{ filename: string; company: string; status: string; error?: string; pdfLog?: string }>
  >([]);

  /** PDF/JSON folder routing after resume generate/update */
  const [routeJobsToAuto, setRouteJobsToAuto] = useState(true);
  const [autoBidPlatforms, setAutoBidPlatforms] = useState<string[]>([
    ...DEFAULT_AUTO_BID_PLATFORMS,
  ]);

  const clearForm = useCallback(() => {
    setCompany("");
    setAbout("");
    setTitle("");
    setJd("");
    setLink("");
    setError("");
    setStoreSuccess("");
  }, []);

  const useCurrentLink = useCallback(async () => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = tabs[0]?.url;
    if (url) setLink(url);
  }, []);

  const autoFillFromActiveTab = useCallback(async () => {
    clearForm();
    setAutoFillStatus("Reading…");
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) {
        setAutoFillStatus("No active tab");
        setTimeout(() => setAutoFillStatus(""), 3000);
        return;
      }
      const url = tab.url ?? "";

      type ExtractRes = {
        ok: boolean;
        company?: string;
        title?: string;
        description?: string;
        link?: string;
        error?: string;
      };

      let res: ExtractRes;
      try {
        res = (await chrome.tabs.sendMessage(tab.id, {
          action: "extractAutoFillJob",
        })) as ExtractRes;
      } catch {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ["content.js"],
        });
        res = (await chrome.tabs.sendMessage(tab.id, {
          action: "extractAutoFillJob",
        })) as ExtractRes;
      }

      if (!res?.ok) {
        setAutoFillStatus(res?.error ?? "Could not read page");
        setTimeout(() => setAutoFillStatus(""), 4000);
        return;
      }

      if (res.company?.trim()) setCompany(res.company.trim());
      if (res.title?.trim()) setTitle(res.title.trim());
      if (res.description?.trim()) setJd(res.description.trim());
      const linkVal = res.link?.trim() ? res.link.trim() : url;
      if (linkVal) setLink(linkVal);

      setAutoFillStatus("Done");
      setTimeout(() => setAutoFillStatus(""), 2000);
    } catch (e) {
      setAutoFillStatus(e instanceof Error ? e.message : "Failed");
      setTimeout(() => setAutoFillStatus(""), 4000);
    }
  }, [clearForm]);

  const highlightKeywordsOnActiveTab = useCallback(async () => {
    setHighlightStatus("Highlighting...");
    setPageNegativeCount(null);
    setPagePositiveCount(null);
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) {
        setHighlightStatus("No active tab");
        return;
      }
      const res = await chrome.tabs.sendMessage(tab.id, {
        action: "highlightKeywords",
        positive: storedPositiveKeywords,
        negative: storedNegativeKeywords,
      });
      if (res?.ok && (typeof res.negativeCount === "number" || typeof res.positiveCount === "number")) {
        setPageNegativeCount(typeof res.negativeCount === "number" ? res.negativeCount : 0);
        setPagePositiveCount(typeof res.positiveCount === "number" ? res.positiveCount : 0);
      }
      setHighlightStatus("Done");
      setTimeout(() => setHighlightStatus(""), 2000);
    } catch (e) {
      setHighlightStatus(e instanceof Error ? e.message : "Failed");
      setTimeout(() => setHighlightStatus(""), 3000);
    }
  }, [storedPositiveKeywords, storedNegativeKeywords]);

  const loadBaseUrl = useCallback(() => {
    getBaseUrl().then(setBaseUrlState);
  }, []);

  const verifyAuth = useCallback(async () => {
    const me = await fetchExtensionMe();
    if (me?.role === "bidder") {
      setLoggedIn(false);
      setBidderBlocked(true);
      return;
    }
    setBidderBlocked(false);
    const ok = !!me || (await checkAuth());
    setLoggedIn(ok);
    if (ok) {
      const [profRes, tplRes] = await Promise.all([
        fetchWithAuth("/api/profiles"),
        fetchWithAuth("/api/templates"),
      ]);
      if (profRes.ok) {
        const data = await profRes.json();
        setProfiles(data);
      }
      if (tplRes.ok) {
        const data = await tplRes.json();
        setTemplates(data);
        if (data.length && !templateId) setTemplateId(data[0]._id);
      }
    }
  }, [templateId]);

  useEffect(() => {
    loadBaseUrl();
  }, [loadBaseUrl]);

  useEffect(() => {
    if (baseUrl) verifyAuth();
    else setLoggedIn(false);
  }, [baseUrl, verifyAuth]);

  useEffect(() => {
    chrome.storage.local.get(
      [
        "autoInitialPrompt",
        "autoNextPath",
        "autoUpdatePath",
        "autoBatchSize",
        "autoDelayBeforePollMs",
        "autoDelayAfterDoneMs",
        "autoUpdatePrompt",
        "autoUpdateNextPath",
        "autoUpdateApplyPath",
        "autoUpdateBatchSize",
        "autoUpdateDelayBeforePollMs",
        "autoUpdateDelayAfterDoneMs",
        "qaWorkerInitialPrompt",
        "qaWorkerBatchSize",
        "qaWorkerDelayBeforePollMs",
        "qaWorkerDelayAfterDoneMs",
        "bidRunFolder",
        "routeJobsToAuto",
        "autoBidPlatforms",
      ],
      async (data) => {
        if (typeof data.autoInitialPrompt === "string") setAutoInitialPrompt(data.autoInitialPrompt);
        if (typeof data.autoNextPath === "string") setAutoNextPath(data.autoNextPath);
        if (typeof data.autoUpdatePath === "string") setAutoUpdatePath(data.autoUpdatePath);
        if (typeof data.autoBatchSize === "string") setAutoBatchSize(data.autoBatchSize);
        if (typeof data.autoDelayBeforePollMs === "string") setAutoDelayBeforePollMs(data.autoDelayBeforePollMs);
        if (typeof data.autoDelayAfterDoneMs === "string") setAutoDelayAfterDoneMs(data.autoDelayAfterDoneMs);
        if (typeof data.autoUpdatePrompt === "string") setAutoUpdatePrompt(data.autoUpdatePrompt);
        if (typeof data.autoUpdateNextPath === "string") setAutoUpdateNextPath(data.autoUpdateNextPath);
        if (typeof data.autoUpdateApplyPath === "string") setAutoUpdateApplyPath(data.autoUpdateApplyPath);
        if (typeof data.autoUpdateBatchSize === "string") setAutoUpdateBatchSize(data.autoUpdateBatchSize);
        if (typeof data.autoUpdateDelayBeforePollMs === "string") setAutoUpdateDelayBeforePollMs(data.autoUpdateDelayBeforePollMs);
        if (typeof data.autoUpdateDelayAfterDoneMs === "string") setAutoUpdateDelayAfterDoneMs(data.autoUpdateDelayAfterDoneMs);
        if (typeof data.qaWorkerInitialPrompt === "string") setQaWorkerInitialPrompt(data.qaWorkerInitialPrompt);
        if (typeof data.qaWorkerBatchSize === "string") setQaWorkerBatchSize(data.qaWorkerBatchSize);
        if (typeof data.qaWorkerDelayBeforePollMs === "string") setQaWorkerDelayBeforePollMs(data.qaWorkerDelayBeforePollMs);
        if (typeof data.qaWorkerDelayAfterDoneMs === "string") setQaWorkerDelayAfterDoneMs(data.qaWorkerDelayAfterDoneMs);
        if (typeof data.bidRunFolder === "string" && data.bidRunFolder.trim()) {
          setBidRunFolder(data.bidRunFolder.trim());
        }
        if (typeof data.routeJobsToAuto === "boolean") {
          setRouteJobsToAuto(data.routeJobsToAuto);
        }
        if (Array.isArray(data.autoBidPlatforms)) {
          const platforms = data.autoBidPlatforms.map(String).filter(Boolean);
          if (platforms.length) setAutoBidPlatforms(platforms);
        }
        const role = await getExtensionRole();
        setExtensionRoleState(role);
      }
    );
  }, []);

  useEffect(() => {
    chrome.storage.local.get(["highlightNegativeKeywords", "highlightPositiveKeywords"], (data) => {
      const negText = typeof data.highlightNegativeKeywords === "string" ? data.highlightNegativeKeywords : "";
      const posText = typeof data.highlightPositiveKeywords === "string" ? data.highlightPositiveKeywords : "";
      setStoredNegativeKeywords(negText.split(/[\n,]/g).map((s) => s.trim().toLowerCase()).filter(Boolean));
      setStoredPositiveKeywords(posText.split(/[\n,]/g).map((s) => s.trim().toLowerCase()).filter(Boolean));
    });
  }, []);

  useEffect(() => {
    const jdLower = jd.trim().toLowerCase();
    if (!jdLower) {
      setJdNegativeCount(0);
      setJdPositiveCount(0);
      return;
    }
    let neg = 0;
    let pos = 0;
    for (const kw of storedNegativeKeywords) {
      if (jdLower.includes(kw)) neg += 1;
    }
    for (const kw of storedPositiveKeywords) {
      if (jdLower.includes(kw)) pos += 1;
    }
    setJdNegativeCount(neg);
    setJdPositiveCount(pos);
  }, [jd, storedNegativeKeywords, storedPositiveKeywords]);

  useEffect(() => {
    chrome.storage.local.set({
      autoInitialPrompt,
      autoNextPath,
      autoUpdatePath,
      autoBatchSize,
      autoDelayBeforePollMs,
      autoDelayAfterDoneMs,
      autoUpdatePrompt,
      autoUpdateNextPath,
      autoUpdateApplyPath,
      autoUpdateBatchSize,
      autoUpdateDelayBeforePollMs,
      autoUpdateDelayAfterDoneMs,
      routeJobsToAuto,
      autoBidPlatforms,
    });
  }, [
    autoInitialPrompt,
    autoNextPath,
    autoUpdatePath,
    autoBatchSize,
    autoDelayBeforePollMs,
    autoDelayAfterDoneMs,
    autoUpdatePrompt,
    autoUpdateNextPath,
    autoUpdateApplyPath,
    autoUpdateBatchSize,
    autoUpdateDelayBeforePollMs,
    autoUpdateDelayAfterDoneMs,
    routeJobsToAuto,
    autoBidPlatforms,
  ]);

  useEffect(() => {
    autoRunningRef.current = autoRunning;
  }, [autoRunning]);

  useEffect(() => {
    autoUpdateRunningRef.current = autoUpdateRunning;
  }, [autoUpdateRunning]);

  useEffect(() => {
    const listener = (
      msg: {
        type: string;
        field?: string;
        value?: string;
        phase?: string;
        status?: string;
        total?: number;
        processed?: number;
        success?: number;
        lastError?: string;
        lastAnswer?: string;
        lastAnswerPreview?: string;
        progress?: {
          running?: boolean;
          status?: string;
          lastError?: string;
          results?: Array<{
            filename: string;
            company: string;
            status: string;
            error?: string;
            pdfLog?: string;
          }>;
        };
      },
      _sender: chrome.runtime.MessageSender
    ) => {
      if (msg.type === "PENDING_FIELD" && msg.field != null && msg.value != null) {
        if (msg.field === "company") setCompany(msg.value);
        else if (msg.field === "title") setTitle(msg.value);
        else if (msg.field === "description") setJd(msg.value);
        else if (msg.field === "link") setLink(msg.value);
      }
      // Handle bulk extraction progress
      if (msg.type === "BULK_PROGRESS") {
        const phase = msg.phase as string;
        setBulkPhase(phase);
        setBulkStatus(msg.status || "");
        
        if (typeof msg.total === "number") setBulkTotal(msg.total);
        if (typeof msg.processed === "number") setBulkProcessed(msg.processed);
        if (typeof msg.success === "number") setBulkSuccess(msg.success);
        
        if (phase === "complete" || phase === "error") {
          setBulkRunning(false);
        }
      }

      if (msg.type === "QA_WORKER_PROGRESS") {
        const phase = msg.phase as string;
        if (typeof msg.status === "string") setQaWorkerStatus(msg.status);
        if (typeof msg.processed === "number") setQaWorkerProcessed(msg.processed);
        if (typeof msg.lastAnswer === "string" && msg.lastAnswer.trim()) {
          setQaLastAnswer(msg.lastAnswer);
        } else if (typeof msg.lastAnswerPreview === "string" && msg.lastAnswerPreview.trim()) {
          setQaLastAnswer(msg.lastAnswerPreview);
        }
        if (typeof msg.lastError === "string") {
          // Sticky ChatGPT recovery is status-only — don't keep it as a red error.
          const err = msg.lastError.trim();
          setQaWorkerLastError(
            /CHATGPT_STUCK|still generating from a previous turn|Worker will open a new chat/i.test(
              err
            )
              ? ""
              : err
          );
        }
        setQaWorkerRunning(phase !== "stopped" && phase !== "error");
        if (phase === "error" && typeof msg.status === "string") {
          const err = msg.status.trim();
          setQaWorkerLastError(
            /CHATGPT_STUCK|still generating from a previous turn|Worker will open a new chat/i.test(
              err
            )
              ? ""
              : err
          );
        }
      }

      if (msg.type === "BID_PROGRESS" && msg.progress) {
        const progress = msg.progress as {
          running?: boolean;
          status?: string;
          lastError?: string;
          lastGptAnswer?: string;
          results?: Array<{
            filename: string;
            company: string;
            status: string;
            error?: string;
            pdfLog?: string;
          }>;
        };
        if (typeof progress.status === "string") setBidStatus(progress.status);
        if (typeof progress.lastError === "string") {
          const err = progress.lastError.trim();
          setBidLastError(
            /CHATGPT_STUCK|still generating from a previous turn|Worker will open a new chat/i.test(
              err
            )
              ? ""
              : err
          );
        }
        if (typeof progress.lastGptAnswer === "string" && progress.lastGptAnswer.trim()) {
          setBidGptAnswer(progress.lastGptAnswer);
        }
        if (Array.isArray(progress.results)) setBidResults(progress.results);
        setBidRunning(!!progress.running);
      }
      
      // Handle auto-run trigger from bulk extraction
      if (msg.type === "START_AUTO_RUN") {
        console.log("[App] Received START_AUTO_RUN trigger");
        setTriggerAutoRun(true);
      }
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, []);

  useEffect(() => {
    chrome.storage.local.get(
      ["pendingCompany", "pendingTitle", "pendingDescription", "pendingLink"],
      (data) => {
        if (data.pendingCompany) {
          setCompany((c) => data.pendingCompany || c);
          chrome.storage.local.remove("pendingCompany");
        }
        if (data.pendingTitle) {
          setTitle((t) => data.pendingTitle || t);
          chrome.storage.local.remove("pendingTitle");
        }
        if (data.pendingDescription) {
          setJd((j) => data.pendingDescription || j);
          chrome.storage.local.remove("pendingDescription");
        }
        if (data.pendingLink) {
          setLink((l) => data.pendingLink || l);
          chrome.storage.local.remove("pendingLink");
        }
      }
    );
  }, [loggedIn]);

  const runCheck = useCallback(async () => {
    const companyTrim = company.trim();
    const linkTrim = link.trim();
    if (!companyTrim && !linkTrim && !profileId) {
      setCompanyExists(false);
      setCompanyExistsInStore(false);
      setLinkExists(false);
      setProfileUsedForCompany(false);
      setProfileUsedForCompanyInStore(false);
      setIsDuplicateJob(false);
      return;
    }
    try {
      const params = new URLSearchParams();
      if (companyTrim) params.set("company", companyTrim);
      if (linkTrim) params.set("link", linkTrim);
      if (profileId) params.set("profileId", profileId);
      const res = await fetchWithAuth(`/api/applications/check?${params.toString()}`);
      if (res.ok) {
        const data = (await res.json()) as CheckResult;
        setCompanyExists(data.companyExists ?? false);
        setCompanyExistsInStore(data.companyExistsInStore ?? false);
        setLinkExists(data.linkExists ?? false);
        setProfileUsedForCompany(data.profileUsedForCompany ?? false);
        setProfileUsedForCompanyInStore(data.profileUsedForCompanyInStore ?? false);
        setIsDuplicateJob(
          data.duplicate ??
            data.profileUsedForCompany ??
            data.profileUsedForCompanyInStore ??
            false
        );
      } else {
        setCompanyExists(false);
        setCompanyExistsInStore(false);
        setLinkExists(false);
        setProfileUsedForCompany(false);
        setProfileUsedForCompanyInStore(false);
        setIsDuplicateJob(false);
      }
    } catch {
      setCompanyExists(false);
      setCompanyExistsInStore(false);
      setLinkExists(false);
      setProfileUsedForCompany(false);
      setProfileUsedForCompanyInStore(false);
      setIsDuplicateJob(false);
    } finally {
    }
  }, [company, link, profileId]);

  useEffect(() => {
    if (!loggedIn) return;
    const t = setTimeout(runCheck, 400);
    return () => clearTimeout(t);
  }, [loggedIn, company, link, profileId, runCheck]);

  const handleSaveBaseUrl = async () => {
    const url = baseUrl.trim().replace(/\/$/, "") || "http://localhost:3000";
    await setBaseUrl(url);
    setBaseUrlState(url);
    setLoggedIn(null);
    await verifyAuth();
  };

  const handleOpenLogin = () => {
    const url = baseUrl.trim() || "http://localhost:3000";
    chrome.tabs.create({ url: `${url.replace(/\/$/, "")}/auth` });
  };

  // const handleGenerate = async (e: React.FormEvent) => {
  //   e.preventDefault();
  //   setError("");
  //   if (!company.trim() || !title.trim() || !jd.trim()) {
  //     setError("Com, Title, and JD are required.");
  //     return;
  //   }
  //   if (!profileId) {
  //     setError("Please select a profile.");
  //     return;
  //   }
  //   setLoading(true);
  //   try {
  //     const res = await fetchWithAuth("/api/generate-resume", {
  //       method: "POST",
  //       headers: { "Content-Type": "application/json" },
  //       body: JSON.stringify({
  //         company: company.trim(),
  //         title: title.trim(),
  //         aboutCompany: about.trim(),
  //         description: jd.trim(),
  //         link: link.trim(),
  //         profileId,
  //       }),
  //     });
  //     const data = await res.json();
  //     if (!res.ok) {
  //       setError((data as { error?: string }).error ?? "Generation failed");
  //       setLoading(false);
  //       return;
  //     }
  //     const applicationId = (data as { id?: string }).id;
  //     if (!applicationId) {
  //       setError("No application ID returned");
  //       setLoading(false);
  //       return;
  //     }
  //     const selectedTemplateId = templateId || templates[0]?._id || "";
  //     const companyName = company.trim();
  //     setLastResult({ applicationId, company: companyName, templateId: selectedTemplateId });
  //     setChatQAList([]);

  //     const pdfRes = await fetchWithAuth(
  //       `/api/applications/${applicationId}/resume-pdf?templateId=${encodeURIComponent(selectedTemplateId)}`
  //     );
  //     if (pdfRes.ok) {
  //       const blob = await pdfRes.blob();
  //       const pdfUrl = URL.createObjectURL(blob);
  //       const a = document.createElement("a");
  //       a.href = pdfUrl;
  //       a.download = `resume-${companyName.replace(/[^a-zA-Z0-9-_]/g, "-")}.pdf`;
  //       a.click();
  //       URL.revokeObjectURL(pdfUrl);
  //     }

  //     setCompany("");
  //     setAbout("");
  //     setTitle("");
  //     setJd("");
  //     setLink("");
  //   } catch (err) {
  //     setError(err instanceof Error ? err.message : "Something went wrong.");
  //   }
  //   setLoading(false);
  // };

  // const handleDownloadResume = async () => {
  //   if (!lastResult) return;
  //   setError("");
  //   try {
  //     const res = await fetchWithAuth(
  //       `/api/applications/${lastResult.applicationId}/resume-pdf?templateId=${encodeURIComponent(lastResult.templateId)}`
  //     );
  //     if (!res.ok) throw new Error("Download failed");
  //     const blob = await res.blob();
  //     const url = URL.createObjectURL(blob);
  //     const a = document.createElement("a");
  //     a.href = url;
  //     a.download = `resume-${lastResult.company.replace(/[^a-zA-Z0-9-_]/g, "-")}.pdf`;
  //     a.click();
  //     URL.revokeObjectURL(url);
  //   } catch (e) {
  //     setError(e instanceof Error ? e.message : "Download failed");
  //   }
  // };

  // const handleDownloadCoverLetter = async () => {
  //   if (!lastResult) return;
  //   setError("");
  //   try {
  //     const res = await fetchWithAuth(`/api/applications/${lastResult.applicationId}`);
  //     if (!res.ok) throw new Error("Failed to load application");
  //     const app = await res.json();
  //     const coverLetter = (app as { coverLetter?: string }).coverLetter ?? "";
  //     downloadCoverLetterPdf(
  //       coverLetter,
  //       `cover-letter-${lastResult.company.replace(/[^a-zA-Z0-9-_]/g, "-")}.pdf`
  //     );
  //   } catch (e) {
  //     setError(e instanceof Error ? e.message : "Download failed");
  //   }
  // };

  const handleStore = async () => {
    setError("");
    setStoreSuccess("");
    if (!profileId) {
      window.alert("Please select a profile before storing.");
      setError("Select a profile before storing.");
      return;
    }
    if (!company.trim() || !title.trim() || !jd.trim() || !link.trim()) {
      setError("Com, Title, JD, and Link are required.");
      return;
    }
    if (isDuplicateJob) {
      setError("This company is already saved for this email (in DB or job JSON).");
      return;
    }
    setStoreLoading(true);
    try {
      const res = await fetchWithAuth("/api/extension/store", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          company: company.trim(),
          title: title.trim(),
          jd: jd.trim(),
          link: link.trim(),
          about: about.trim(),
          profileId,
          templateId: templateId || undefined,
          skipGoogleSheet: true,
          // Side-panel Manual save may store LinkedIn; JobRight auto paths never send this.
          allowLinkedIn: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError((data as { error?: string }).error ?? "Manual save failed");
        return;
      }
      const savedCompany = company.trim();
      setCompany("");
      setAbout("");
      setTitle("");
      setJd("");
      setLink("");
      setStoreSuccess(`Saved “${savedCompany}” to data/job-json for the selected profile.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Manual save failed");
    } finally {
      setStoreLoading(false);
    }
  };

  const sendMessageToTab = useCallback(async (tabId: number, message: unknown) => {
    const { sendTabMessage } = await import("../tab-messaging");
    return sendTabMessage(tabId, message as Record<string, unknown>, { slot: "resume" });
  }, []);

  const buildNextPathWithExclusions = useCallback((basePath: string, excludedStoredAt: Set<string>) => {
    if (excludedStoredAt.size === 0) return basePath;
    const param = encodeURIComponent(Array.from(excludedStoredAt).join(","));
    return `${basePath}${basePath.includes("?") ? "&" : "?"}excludeStoredAt=${param}`;
  }, []);

  const getChatGptTab = useCallback(async (): Promise<chrome.tabs.Tab | null> => {
    const framesUrl = chrome.runtime.getURL("dashboard.html") + "#/resume";
    const frameTabs = await chrome.tabs.query({ url: `${framesUrl}*` });
    if (frameTabs[0]) return frameTabs[0];
    const tabs = await chrome.tabs.query({});
    const match = tabs.find((t) => {
      const url = t.url ?? "";
      return /^https:\/\/(chatgpt\.com|chat\.openai\.com)\//i.test(url);
    });
    return match ?? null;
  }, []);

  const openChatGptTab = useCallback(async () => {
    const { openOrFocusChatGptFramesPage } = await import("../chatgpt-frames-api");
    const tab = await openOrFocusChatGptFramesPage();
    if (tab.id != null) setAutoChatTabId(tab.id);
  }, []);

  const stopAutoRun = useCallback(() => {
    autoRunningRef.current = false;
    setAutoRunning(false);
    setAutoStatus("Stopping...");
  }, []);

  const stopAutoUpdate = useCallback(() => {
    autoUpdateRunningRef.current = false;
    setAutoUpdateRunning(false);
    setAutoUpdateStatus("Stopping...");
  }, []);

  const markJobJsonFailed = useCallback(
    async (opts: {
      storedAt?: string;
      filename?: string;
      filePath?: string;
      error: string;
      phase: "generate" | "update";
    }) => {
      try {
        await fetchWithAuth("/api/extension/job-json/mark-failed", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(opts),
        });
      } catch {
        // best-effort
      }
    },
    []
  );

  const importJobJsonToPdf = useCallback(
    async (opts: { filePath?: string | null; filename?: string | null }) => {
      const filePath = opts.filePath?.trim() || "";
      const filename = opts.filename?.trim() || "";
      if (!filePath && !filename) return;
      const importRes = await fetchWithAuth("/api/extension/job-json/import-one", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(filePath ? { filePath } : { filename }),
          routeToAuto: false,
          autoPlatforms: [],
        }),
      });
      const importBody = (await importRes.json()) as {
        success?: boolean;
        error?: string;
        reason?: string;
        bucket?: string;
      };
      if (!importRes.ok || importBody.success === false) {
        throw new Error(importBody.error || importBody.reason || "Import PDF failed");
      }
      return importBody.bucket;
    },
    []
  );

  const runAutomation = useCallback(async () => {
    autoRunningRef.current = true;
    setAutoRunning(true);
    setAutoLastError("");
    setAutoStatus("Opening ChatGPT frames...");

    const nextPath = autoNextPath.trim();
    const updatePath = autoUpdatePath.trim();
    const batchSize = Math.max(1, Number.parseInt(autoBatchSize, 10) || 10);
    const delayBeforePoll = parseDelayMs(autoDelayBeforePollMs, 2000);
    const delayAfterDone = parseDelayMs(autoDelayAfterDoneMs, 1200);
    let processedInCurrentChat = 0;
    const failedStoredAt = new Set<string>();

    const waitBetweenJobs = async (reason: string) => {
      if (delayAfterDone <= 0 || !autoRunningRef.current) return;
      setAutoStatus(`Waiting ${delayAfterDone}ms before next (${reason})...`);
      await sleepMs(delayAfterDone);
    };

    try {
      const { ensureChatGptTabReady } = await import("../tab-messaging");
      let tab = await getChatGptTab();
      if (!tab?.id) {
        setAutoStatus("Opening ChatGPT frames page...");
        await openChatGptTab();
        tab = await getChatGptTab();
        await sleepMs(2500);
      }
      if (!tab?.id) {
        throw new Error("Unable to open ChatGPT frames page.");
      }

      setAutoChatTabId(tab.id);
      setAutoStatus("Waiting for Session A frame...");
      await ensureChatGptTabReady(tab.id, "resume");
      const ping = (await sendMessageToTab(tab.id, {
        action: "chatgptPing",
      })) as { ok: boolean; isChatGpt?: boolean; error?: string };
      if (!ping?.ok || !ping.isChatGpt) {
        throw new Error(
          ping?.error || "Session A frame not ready. Log into ChatGPT in the frames page."
        );
      }

      while (true) {
        if (!autoRunningRef.current) {
          setAutoStatus("Stopped");
          break;
        }

        setAutoStatus("Fetching next JSON...");
        const nextRes = await fetchWithAuth(buildNextPathWithExclusions(nextPath, failedStoredAt));
        const nextData = (await nextRes.json()) as AutoNextResponse;
        if (!nextRes.ok || !nextData.success) {
          throw new Error(nextData.error || "Failed to fetch next JSON data.");
        }

        setAutoRemaining(nextData.remaining ?? null);
        if (!nextData.data || nextData.remaining <= 0) {
          setAutoStatus("Completed");
          setAutoRunning(false);
          break;
        }

        const currentStoredAt =
          typeof (nextData.data as { _storedAt?: unknown })._storedAt === "string"
            ? ((nextData.data as { _storedAt?: string })._storedAt || "").trim()
            : "";

        try {
          if (processedInCurrentChat === 0 || processedInCurrentChat >= batchSize) {
            setAutoStatus("Creating new chat and waiting for initial prompt reply...");
            const newChatRes = (await sendMessageToTab(tab.id, {
              action: "chatgptNewChat",
              initialPrompt: autoInitialPrompt,
              delayMsAfterCreate: 1500,
              timeoutMs: 180000,
            })) as { ok: boolean; error?: string };
            if (!newChatRes.ok) throw new Error(newChatRes.error || "Failed to create new chat.");
            processedInCurrentChat = 0;
          }

          const jsonText = JSON.stringify(nextData.data);
          setAutoCurrentJsonPreview(jsonText.slice(0, 300));
          setAutoStatus("Sending JSON to ChatGPT...");

          const submitRes = (await sendMessageToTab(tab.id, {
            action: "chatgptSubmitPrompt",
            prompt: jsonText,
            delayMsBeforePoll: delayBeforePoll,
            // Short settle after ChatGPT finishes; inter-job pause uses delayAfterDone below.
            delayMsAfterDone: 800,
            timeoutMs: 600000,
          })) as { ok: boolean; code?: string; error?: string };

          if (!submitRes.ok) throw new Error(submitRes.error || "Failed to submit prompt.");

          const codeText = (submitRes.code || "").trim();
          setAutoLastCodePreview(codeText.slice(0, 300));
          if (!codeText) {
            throw new Error("No code returned from ChatGPT");
          }

          setAutoStatus("Updating server...");
          const updateRes = await fetchWithAuth(updatePath, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              json: jsonText,
              data: nextData.data,
              code: codeText,
            }),
          });
          const updateData = (await updateRes.json()) as AutoUpdateResponse;
          if (!updateRes.ok || !updateData.success) {
            throw new Error(updateData.error || "Failed to update processed JSON.");
          }

          setAutoStatus("Importing PDF / moving to auto or manually…");
          const bucket = await importJobJsonToPdf({
            filePath: updateData.file || nextData.file,
            filename: updateData.filename || nextData.filename,
          });
          processedInCurrentChat += 1;
          setAutoProcessed((value) => value + 1);
          setAutoStatus(`Processed one JSON → ${bucket || "folder"}`);
          await waitBetweenJobs("job saved");
        } catch (itemErr) {
          const itemErrorMessage = itemErr instanceof Error ? itemErr.message : "Failed to process item.";
          if (currentStoredAt) failedStoredAt.add(currentStoredAt);
          await markJobJsonFailed({
            storedAt: currentStoredAt || undefined,
            filename: nextData.filename || undefined,
            filePath: nextData.file || undefined,
            error: itemErrorMessage,
            phase: "generate",
          });
          processedInCurrentChat += 1;
          setAutoLastError(itemErrorMessage);
          setAutoStatus("Skipped one failed JSON and continuing...");
          await waitBetweenJobs("after error");
          continue;
        }
      }
    } catch (err) {
      setAutoLastError(err instanceof Error ? err.message : "Auto run failed");
      setAutoStatus("Failed");
    } finally {
      autoRunningRef.current = false;
      setAutoRunning(false);
    }
  }, [
    autoBatchSize,
    autoDelayAfterDoneMs,
    autoDelayBeforePollMs,
    autoInitialPrompt,
    autoNextPath,
    autoUpdatePath,
    buildNextPathWithExclusions,
    getChatGptTab,
    importJobJsonToPdf,
    markJobJsonFailed,
    openChatGptTab,
    sendMessageToTab,
  ]);

  // Trigger auto-run when requested by bulk extraction
  useEffect(() => {
    if (triggerAutoRun && !autoRunning) {
      console.log("[App] Triggering runAutomation from bulk extraction");
      setTriggerAutoRun(false); // Reset trigger
      runAutomation().catch((err) => {
        console.error("[App] Auto-run failed:", err);
      });
    }
  }, [triggerAutoRun, autoRunning, runAutomation]);

  const runAutoUpdate = useCallback(async () => {
    autoUpdateRunningRef.current = true;
    setAutoUpdateRunning(true);
    setAutoUpdateLastError("");
    setAutoUpdateStatus("Opening ChatGPT frames...");

    const nextPath = autoUpdateNextPath.trim();
    const applyPath = autoUpdateApplyPath.trim();
    const batchSize = Math.max(1, Number.parseInt(autoUpdateBatchSize, 10) || 10);
    const delayBeforePoll = parseDelayMs(autoUpdateDelayBeforePollMs, 2000);
    const delayAfterDone = parseDelayMs(autoUpdateDelayAfterDoneMs, 1200);
    let processedInCurrentChat = 0;
    const failedStoredAt = new Set<string>();

    const waitBetweenJobs = async (reason: string) => {
      if (delayAfterDone <= 0 || !autoUpdateRunningRef.current) return;
      setAutoUpdateStatus(`Waiting ${delayAfterDone}ms before next (${reason})...`);
      await sleepMs(delayAfterDone);
    };

    try {
      const { ensureChatGptTabReady } = await import("../tab-messaging");
      let tab = await getChatGptTab();
      if (!tab?.id) {
        setAutoUpdateStatus("Opening ChatGPT frames page...");
        await openChatGptTab();
        tab = await getChatGptTab();
        await sleepMs(2500);
      }
      if (!tab?.id) {
        throw new Error("Unable to open ChatGPT frames page.");
      }

      setAutoUpdateChatTabId(tab.id);
      setAutoUpdateStatus("Waiting for Session A frame...");
      await ensureChatGptTabReady(tab.id, "resume");
      const ping = (await sendMessageToTab(tab.id, {
        action: "chatgptPing",
      })) as { ok: boolean; isChatGpt?: boolean; error?: string };
      if (!ping?.ok || !ping.isChatGpt) {
        throw new Error(
          ping?.error || "Session A frame not ready. Log into ChatGPT in the frames page."
        );
      }

      while (true) {
        if (!autoUpdateRunningRef.current) {
          setAutoUpdateStatus("Stopped");
          break;
        }

        setAutoUpdateStatus("Fetching next JSON for update...");
        const nextRes = await fetchWithAuth(buildNextPathWithExclusions(nextPath, failedStoredAt));
        const nextData = (await nextRes.json()) as AutoNextResponse;
        if (!nextRes.ok || !nextData.success) {
          throw new Error(nextData.error || "Failed to fetch next JSON data for update.");
        }

        setAutoUpdateRemaining(nextData.remaining ?? null);
        if (!nextData.data || nextData.remaining <= 0) {
          setAutoUpdateStatus("Completed");
          setAutoUpdateRunning(false);
          break;
        }

        const currentStoredAt =
          typeof (nextData.data as { _storedAt?: unknown })._storedAt === "string"
            ? ((nextData.data as { _storedAt?: string })._storedAt || "").trim()
            : "";

        try {
          if (processedInCurrentChat === 0 || processedInCurrentChat >= batchSize) {
            setAutoUpdateStatus("Creating new chat and waiting for initial prompt reply...");
            const newChatRes = (await sendMessageToTab(tab.id, {
              action: "chatgptNewChat",
              initialPrompt: autoUpdatePrompt,
              delayMsAfterCreate: 1500,
              timeoutMs: 180000,
            })) as { ok: boolean; error?: string };
            if (!newChatRes.ok) throw new Error(newChatRes.error || "Failed to create new chat.");
            processedInCurrentChat = 0;
          }

          const jsonText = JSON.stringify(nextData.data);
          setAutoUpdateCurrentJsonPreview(jsonText.slice(0, 300));
          setAutoUpdateStatus("Sending JSON to ChatGPT...");

          const submitRes = (await sendMessageToTab(tab.id, {
            action: "chatgptSubmitPrompt",
            prompt: jsonText,
            delayMsBeforePoll: delayBeforePoll,
            delayMsAfterDone: 800,
            timeoutMs: 600000,
          })) as { ok: boolean; code?: string; error?: string };

          if (!submitRes.ok) throw new Error(submitRes.error || "Failed to submit prompt.");

          const updatesText = (submitRes.code || "").trim();
          setAutoUpdateLastUpdatesPreview(updatesText.slice(0, 300));
          if (!updatesText) {
            throw new Error("No updates returned from ChatGPT");
          }

          setAutoUpdateStatus("Applying updates to server...");
          const updateRes = await fetchWithAuth(applyPath, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              json: jsonText,
              data: nextData.data,
              updates: updatesText,
            }),
          });
          const updateData = (await updateRes.json()) as AutoUpdateResponse;
          if (!updateRes.ok || !updateData.success) {
            throw new Error(updateData.error || "Failed to apply updates.");
          }

          setAutoUpdateStatus("Importing PDF / moving to auto or manually…");
          const bucket = await importJobJsonToPdf({
            filePath: updateData.file || nextData.file,
            filename: updateData.filename || nextData.filename,
          });
          processedInCurrentChat += 1;
          setAutoUpdateProcessed((value) => value + 1);
          setAutoUpdateStatus(`Processed one JSON → ${bucket || "folder"}`);
          await waitBetweenJobs("job updated");
        } catch (itemErr) {
          const itemErrorMessage = itemErr instanceof Error ? itemErr.message : "Failed to process item.";
          if (currentStoredAt) failedStoredAt.add(currentStoredAt);
          await markJobJsonFailed({
            storedAt: currentStoredAt || undefined,
            filename: nextData.filename || undefined,
            filePath: nextData.file || undefined,
            error: itemErrorMessage,
            phase: "update",
          });
          processedInCurrentChat += 1;
          setAutoUpdateLastError(itemErrorMessage);
          setAutoUpdateStatus("Skipped one failed JSON and continuing...");
          await waitBetweenJobs("after error");
          continue;
        }
      }
    } catch (err) {
      setAutoUpdateLastError(err instanceof Error ? err.message : "Auto update failed");
      setAutoUpdateStatus("Failed");
    } finally {
      autoUpdateRunningRef.current = false;
      setAutoUpdateRunning(false);
    }
  }, [
    autoUpdateBatchSize,
    autoUpdateDelayAfterDoneMs,
    autoUpdateDelayBeforePollMs,
    autoUpdatePrompt,
    autoUpdateNextPath,
    autoUpdateApplyPath,
    buildNextPathWithExclusions,
    getChatGptTab,
    importJobJsonToPdf,
    markJobJsonFailed,
    openChatGptTab,
    sendMessageToTab,
  ]);

  const handleBulkExtraction = useCallback(async () => {
    if (!profileId) {
      setError("Select a profile before bulk save.");
      return;
    }
    const jobCount = Math.max(1, Math.min(100, Number.parseInt(bulkJobCount, 10) || 10));
    const delayBetweenJobsMs = Math.max(
      0,
      Math.min(60, Number.parseFloat(bulkDelaySeconds) || 3)
    ) * 1000;
    
    setBulkRunning(true);
    setBulkPhase("starting");
    setBulkStatus("Starting bulk save (role must match selected profile)...");
    setBulkTotal(jobCount);
    setBulkProcessed(0);
    setBulkSuccess(0);
    setError("");
    
    try {
      const response = await chrome.runtime.sendMessage({
        action: "startBulkJobExtraction",
        maxJobs: jobCount,
        profileId,
        templateId: templateId || undefined,
        baseUrl: baseUrl.trim() || "http://localhost:3000",
        delayBetweenJobsMs,
      });
      
      if (!response?.ok) {
        throw new Error(response?.error || "Bulk extraction failed");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Bulk extraction failed");
      setBulkRunning(false);
      setBulkStatus("Failed");
    }
  }, [profileId, templateId, baseUrl, bulkJobCount, bulkDelaySeconds]);

  const handleExtensionRoleChange = useCallback(async (role: ExtensionRole) => {
    setExtensionRoleState(role);
    await setExtensionRole(role);
  }, []);

  const persistQaWorkerSettings = useCallback(() => {
    chrome.storage.local.set({
      qaWorkerInitialPrompt,
      qaWorkerBatchSize,
      qaWorkerDelayBeforePollMs,
      qaWorkerDelayAfterDoneMs,
    });
  }, [qaWorkerInitialPrompt, qaWorkerBatchSize, qaWorkerDelayBeforePollMs, qaWorkerDelayAfterDoneMs]);

  const handleStartQaWorker = useCallback(async () => {
    setQaWorkerLastError("");
    setQaWorkerProcessed(0);
    setQaWorkerStatus("Starting...");
    persistQaWorkerSettings();
    try {
      const response = (await chrome.runtime.sendMessage({
        action: "startChatGptWorker",
        initialPrompt: qaWorkerInitialPrompt,
        batchSize: Number.parseInt(qaWorkerBatchSize, 10) || 10,
        delayBeforePollMs: Number.parseInt(qaWorkerDelayBeforePollMs, 10) || 2000,
        delayAfterDoneMs: Number.parseInt(qaWorkerDelayAfterDoneMs, 10) || 1200,
      })) as
        | { ok?: boolean; started?: boolean; alreadyRunning?: boolean; error?: string }
        | undefined;

      if (response === undefined) {
        throw new Error(
          "Extension background did not respond. Reload the extension at chrome://extensions."
        );
      }
      if (!response.ok) {
        throw new Error(response.error || "Failed to start worker");
      }
      setQaWorkerRunning(true);
      if (response.alreadyRunning) {
        setQaWorkerStatus("Worker already running — open chatgpt.com and stay logged in");
      } else if (response.started) {
        setQaWorkerStatus("Worker started — open chatgpt.com and stay logged in");
      }
    } catch (err) {
      setQaWorkerRunning(false);
      setQaWorkerStatus("Failed to start");
      setQaWorkerLastError(err instanceof Error ? err.message : "Failed to start worker");
    }
  }, [
    persistQaWorkerSettings,
    qaWorkerInitialPrompt,
    qaWorkerBatchSize,
    qaWorkerDelayBeforePollMs,
    qaWorkerDelayAfterDoneMs,
  ]);

  const handleStopQaWorker = useCallback(() => {
    chrome.runtime.sendMessage({ action: "stopChatGptWorker" }).catch(() => {});
    setQaWorkerRunning(false);
    setQaWorkerStatus("Stopping...");
  }, []);

  const handleTestQaBridge = useCallback(async () => {
    const question = qaTestQuestion.trim();
    if (!question) {
      setError("Enter a test question first.");
      return;
    }
    setQaTestLoading(true);
    setQaTestAnswer("");
    setError("");
    try {
      const prompt = buildApplicationQuestionPrompt({
        questionLabel: question,
        company: company.trim() || undefined,
        title: title.trim() || undefined,
        jdSnippet: jd.trim().slice(0, 1500) || undefined,
      });
      const job = await createQaJob({
        questionLabel: question,
        prompt,
        profileId: profileId || undefined,
        context: {
          company: company.trim() || undefined,
          title: title.trim() || undefined,
        },
      });
      setQaWorkerStatus(`Waiting for answer (job ${job.id.slice(-6)})...`);
      const answered = await waitForQaAnswer(job.id, { timeoutMs: 180000, intervalMs: 1500 });
      setQaTestAnswer(answered.answer || "");
      setQaWorkerStatus("Test question answered");
    } catch (err) {
      setError(err instanceof Error ? err.message : "QA bridge test failed");
    } finally {
      setQaTestLoading(false);
    }
  }, [qaTestQuestion, company, title, jd, profileId]);

  const persistBidSettings = useCallback(() => {
    chrome.storage.local.set({
      bidRunFolder: bidRunFolder.trim(),
    });
  }, [bidRunFolder]);

  const handleLoadBidPreview = useCallback(async () => {
    setBidLastError("");
    try {
      const folder = bidRunFolder.trim() || undefined;
      const data = await fetchBidJobs({
        runFolder: folder,
        limit: 100,
        skipSubmitted: false,
      });
      if (data.runFolder) setBidRunFolder(data.runFolder);
      const pendingJobs = data.jobs.filter(
        (job) => job.bidStatus !== "failed" && job.bidStatus !== "submitted"
      );
      setBidPreviewJobs(pendingJobs);
      setBidFailedCount(data.failedCount);
      setBidFailedSamples(data.failedSamples);
      const failedNote =
        data.failedCount > 0 ? ` · ${data.failedCount} failed (reset to retry)` : "";
      if (pendingJobs.length) {
        setBidStatus(
          `Loaded ${pendingJobs.length} pending job(s) from ${data.runFolder}${failedNote}`
        );
      } else if (data.runFolderFallback) {
        setBidStatus(
          `No jobs in ${data.requestedRunFolder}; using ${data.runFolder}${failedNote}`
        );
      } else if (data.folders?.length) {
        setBidStatus(
          `No pending jobs. Available folders: ${data.folders.join(", ")}${failedNote}`
        );
      } else {
        setBidStatus(`No jobs in data/auto/job${failedNote}`);
      }
    } catch (err) {
      setBidLastError(err instanceof Error ? err.message : "Failed to load bid jobs");
      setBidStatus("Load failed");
    }
  }, [bidRunFolder]);

  useEffect(() => {
    if (loggedIn) {
      handleLoadBidPreview().catch(() => {});
    }
  }, [loggedIn, handleLoadBidPreview]);

  const handleOpenFirstBidJob = useCallback(async () => {
    const job = bidPreviewJobs[0];
    if (!job?.link) {
      setBidLastError("Load jobs first — no job link available.");
      return;
    }
    await chrome.tabs.create({ url: job.link, active: true });
    setBidStatus(`Opened ${job.company}`);
  }, [bidPreviewJobs]);

  const handleApplyFirstBidJob = useCallback(async () => {
    setBidLastError("");
    setBidGptAnswer("");
    setBidResults([]);
    setBidRunning(true);
    setBidStatus("Starting job #1...");
    let started = false;
    try {
      const response = (await chrome.runtime.sendMessage({
        action: "startSingleBidJob",
        runFolder: bidRunFolder.trim() || undefined,
        jobIndex: 0,
        autoSubmit: bidAutoSubmit,
        useChatGpt: true,
      })) as { ok?: boolean; started?: boolean; error?: string } | undefined;

      if (response === undefined) {
        throw new Error(
          "Extension background did not respond. Reload the extension at chrome://extensions, then try again."
        );
      }
      if (!response.ok) {
        throw new Error(response.error || "Failed to apply first job");
      }
      if (response.started) {
        started = true;
        setBidStatus("Applying job #1 — watch status below...");
        return;
      }
      setBidStatus("Done");
    } catch (err) {
      setBidLastError(err instanceof Error ? err.message : "Apply first job failed");
      setBidStatus("Failed");
    } finally {
      if (!started) {
        setBidRunning(false);
        handleLoadBidPreview().catch(() => {});
      }
    }
  }, [bidRunFolder, bidAutoSubmit, handleLoadBidPreview]);

  const handleStartBidBatch = useCallback(async () => {
    setBidLastError("");
    setBidGptAnswer("");
    setBidResults([]);
    setBidRunning(true);
    setBidStatus("Starting bid batch...");
    let started = false;
    try {
      const response = (await chrome.runtime.sendMessage({
        action: "startBidBatch",
        runFolder: bidRunFolder.trim() || undefined,
        autoSubmit: bidAutoSubmit,
        useChatGpt: true,
      })) as { ok?: boolean; started?: boolean; error?: string } | undefined;

      if (response === undefined) {
        throw new Error(
          "Extension background did not respond. Reload the extension at chrome://extensions, then try again."
        );
      }
      if (!response.ok) {
        throw new Error(response?.error || "Failed to start bid batch");
      }
      if (response.started) {
        started = true;
        setBidStatus("Batch running — watch status below...");
        return;
      }
      setBidStatus("Batch complete");
    } catch (err) {
      setBidLastError(err instanceof Error ? err.message : "Bid batch failed");
      setBidStatus("Failed");
    } finally {
      if (!started) {
        setBidRunning(false);
        handleLoadBidPreview().catch(() => {});
      }
    }
  }, [
    bidRunFolder,
    bidAutoSubmit,
    handleLoadBidPreview,
  ]);

  const handleStopBidBatch = useCallback(() => {
    chrome.runtime.sendMessage({ action: "stopBidBatch" }).catch(() => {});
    setBidRunning(false);
    setBidStatus("Stopping...");
  }, []);

  const handleResetFailedBidJobs = useCallback(async () => {
    if (bidRunning) {
      setBidLastError("Stop apply before resetting failed jobs.");
      return;
    }
    setBidLastError("");
    setBidResetting(true);
    try {
      const result = await resetFailedBidJobsApi({
        runFolder: bidRunFolder.trim() || undefined,
      });
      await handleLoadBidPreview();
      setBidStatus(
        result.resetCount > 0
          ? `Reset ${result.resetCount} failed job(s) to pending. Apply all to retry.`
          : "No failed apply jobs to reset."
      );
    } catch (err) {
      setBidLastError(err instanceof Error ? err.message : "Reset failed apply jobs failed");
    } finally {
      setBidResetting(false);
    }
  }, [bidRunning, bidRunFolder, handleLoadBidPreview]);

  // const handleChatSubmit = async (e: React.FormEvent) => {
  //   e.preventDefault();
  //   if (!lastResult || !chatQuestions.trim()) return;
  //   const promptText = chatQuestions.trim();
  //   setChatLoading(true);
  //   setError("");
  //   try {
  //     const res = await fetchWithAuth(`/api/applications/${lastResult.applicationId}/answer-questions`, {
  //       method: "POST",
  //       headers: { "Content-Type": "application/json" },
  //       body: JSON.stringify({ prompt: promptText }),
  //     });
  //     const data = await res.json();
  //     if (!res.ok) throw new Error((data as { error?: string }).error ?? "Failed to get answers");
  //     const answer = (data as { answer?: string }).answer ?? "";
  //     setChatQAList((prev) => [...prev, { q: promptText, a: answer }]);
  //     setChatQuestions("");
  //   } catch (err) {
  //     setError(err instanceof Error ? err.message : "Failed to get answers");
  //   } finally {
  //     setChatLoading(false);
  //   }
  // };

  if (loggedIn === null && baseUrl) {
    return (
      <div style={{ padding: "8px 0" }}>
        <p>Checking login…</p>
      </div>
    );
  }

  if (!baseUrl || !loggedIn) {
    return (
      <div>
        <h2 style={{ margin: "0 0 12px", fontSize: "16px" }}>HereX</h2>
        {bidderBlocked ? (
          <p className="error" style={{ marginBottom: "8px" }}>
            Bidder accounts use the HereX Bidder extension side panel.
          </p>
        ) : null}
        <label>Server address</label>
        <input
          type="url"
          value={baseUrl}
          onChange={(e) => setBaseUrlState(e.target.value)}
          placeholder="http://localhost:3000"
          style={{ marginBottom: "8px" }}
        />
        <button type="button" className="btn-primary" onClick={handleSaveBaseUrl} style={{ marginBottom: "8px" }}>
          Save URL
        </button>
        {baseUrl && !loggedIn && (
          <>
            <label>Email or username</label>
            <input
              type="text"
              value={loginEmail}
              onChange={(e) => setLoginEmail(e.target.value)}
              placeholder="Email or username"
              style={{ marginBottom: "8px" }}
            />
            <label>Password</label>
            <input
              type="password"
              value={loginPassword}
              onChange={(e) => setLoginPassword(e.target.value)}
              placeholder="Password"
              style={{ marginBottom: "8px" }}
            />
            {loginError ? <p className="error">{loginError}</p> : null}
            <button
              type="button"
              className="btn-primary"
              disabled={loginLoading || !loginEmail.trim() || !loginPassword}
              onClick={async () => {
                setLoginLoading(true);
                setLoginError("");
                try {
                  const url = baseUrl.trim().replace(/\/$/, "") || "http://localhost:3000";
                  await setBaseUrl(url);
                  setBaseUrlState(url);
                  const user = await loginWithCredentials(loginEmail, loginPassword);
                  setLoginPassword("");
                  if (user.role === "bidder") {
                    await logoutExtension();
                    setBidderBlocked(true);
                    setLoggedIn(false);
                    setLoginError("Bidder accounts use the HereX Bidder extension side panel.");
                    return;
                  }
                  await verifyAuth();
                } catch (e) {
                  setLoginError(e instanceof Error ? e.message : "Login failed");
                } finally {
                  setLoginLoading(false);
                }
              }}
              style={{ marginBottom: "8px" }}
            >
              {loginLoading ? "Logging in…" : "Log in"}
            </button>
            <p style={{ margin: "8px 0", fontSize: "13px", color: "#71717a" }}>
              Or log in to the app in a tab, then click below.
            </p>
            <button type="button" className="btn-secondary" onClick={handleOpenLogin}>
              Open login page
            </button>
            <button type="button" className="btn-secondary" onClick={verifyAuth} style={{ marginLeft: "8px" }}>
              I’ve logged in
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <div>
      <h2 style={{ margin: "0 0 6px", fontSize: "13px" }}>HereX</h2>
      <p style={{ margin: "0 0 8px", fontSize: "11px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
        <button
          type="button"
          className="link-style"
          onClick={() => {
            const url = chrome.runtime.getURL("dashboard.html");
            chrome.tabs.create({ url });
          }}
        >
          Open HereX dashboard
        </button>
        <span style={{ color: "#71717a" }}>·</span>
        <button type="button" className="link-style" onClick={clearForm}>
          Clear form
        </button>
      </p>
      <form onSubmit={(e) => e.preventDefault()}>
        <div style={{ marginBottom: "6px" }}>
          <label>Profile</label>
          <select
            value={profileId}
            onChange={(e) => setProfileId(e.target.value)}
            style={{
              borderColor: profileUsedForCompany || profileUsedForCompanyInStore ? "#dc2626" : undefined,
              borderWidth: profileUsedForCompany || profileUsedForCompanyInStore ? 2 : undefined,
            }}
          >
            <option value="">Select profile</option>
            {profiles.map((p) => (
              <option key={p._id} value={p._id}>
                {p.profile?.info?.name ?? p._id}
              </option>
            ))}
          </select>
        </div>
        <div style={{ marginBottom: "6px" }}>
          <label>Resume theme</label>
          <select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
            <option value="">Select theme</option>
            {templates.map((t) => (
              <option key={t._id} value={t._id}>
                {t.name ?? t._id}
              </option>
            ))}
          </select>
        </div>
        <div style={{ marginBottom: "6px" }}>
          <label>Com *</label>
          <input
            type="text"
            value={company}
            onChange={(e) => setCompany(e.target.value)}
            required
            placeholder="Company name"
            style={{
              borderColor: companyExists || companyExistsInStore ? "#dc2626" : undefined,
              borderWidth: companyExists || companyExistsInStore ? 2 : undefined,
            }}
          />
        </div>
        <div style={{ marginBottom: "6px", display: "none" }}>
          <label>about</label>
          <textarea
            value={about}
            onChange={(e) => setAbout(e.target.value)}
            placeholder="About company"
            rows={1}
          />
        </div>
        <div style={{ marginBottom: "6px" }}>
          <label>Title *</label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            placeholder="Job title"
          />
        </div>
        <div style={{ marginBottom: "6px" }}>
          <label>
            JD *
            <button
              type="button"
              onClick={highlightKeywordsOnActiveTab}
              style={{ marginLeft: "6px", background: "none", border: "none", padding: 0, cursor: "pointer", fontSize: "11px", color: "#2563eb", textDecoration: "underline" }}
              title="Scan active tab and highlight positive/negative keywords"
            >
              check
            </button>
            {(pageNegativeCount !== null || pagePositiveCount !== null) && (
              <span style={{ marginLeft: "6px", fontSize: "11px", fontWeight: "normal", color: "#71717a" }}>
                (negative: <span style={{ color: "#dc2626" }}>{pageNegativeCount ?? 0}</span>, positive: <span style={{ color: "#16a34a" }}>{pagePositiveCount ?? 0}</span>)
              </span>
            )}
            {highlightStatus && <span style={{ marginLeft: "6px", fontSize: "11px", color: "#71717a" }}>{highlightStatus}</span>}
          </label>
          <textarea
            value={jd}
            onChange={(e) => setJd(e.target.value)}
            required
            placeholder="Job description"
            rows={3}
            style={{
              borderColor: jdNegativeCount > 0 ? "#dc2626" : jdPositiveCount > 0 ? "#16a34a" : undefined,
              borderWidth: jdNegativeCount > 0 || jdPositiveCount > 0 ? 2 : undefined,
            }}
          />
        </div>
        <div style={{ marginBottom: "6px" }}>
          <label>
            Link *
            <button type="button" className="link-style" onClick={useCurrentLink} style={{ marginLeft: "6px" }}>
              use this link
            </button>
          </label>
          <input
            type="url"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            required
            placeholder="Job link"
            style={{
              borderColor: linkExists ? "#dc2626" : undefined,
              borderWidth: linkExists ? 2 : undefined,
            }}
          />
        </div>
        <div className="fill-by-row">
          <button
            type="button"
            className="link-style"
            onClick={autoFillFromActiveTab}
            title="Clears the form, then fills from the active tab (JobRight, Indeed, …)"
          >
            Auto-fill
          </button>
          {autoFillStatus && <span>{autoFillStatus}</span>}
        </div>

        <details style={{ marginTop: "8px", borderTop: "1px solid #e4e4e7", paddingTop: "8px" }}>
          <summary style={{ margin: "0 0 6px", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}>
            🚀 Bulk Job Extraction (JobRight)
          </summary>
          <p style={{ margin: "0 0 8px", fontSize: "11px", color: "#71717a" }}>
            Uses the profile selected above. Detects each job&apos;s role; saves JSON only when
            it matches that profile. Keeps searching until the target number of jobs are
            actually saved. Skips LinkedIn / duplicates. Marks &quot;Already
            Applied&quot; after each visit.
          </p>
          <div style={{ marginBottom: "6px" }}>
            <label>Number of jobs to save (1-100)</label>
            <input
              type="number"
              min="1"
              max="100"
              value={bulkJobCount}
              onChange={(e) => setBulkJobCount(e.target.value)}
              disabled={bulkRunning}
              placeholder="10"
              style={{ width: "100%" }}
            />
          </div>
          <div style={{ marginBottom: "6px" }}>
            <label>Delay between jobs (seconds)</label>
            <input
              type="number"
              min="0"
              max="60"
              step="0.5"
              value={bulkDelaySeconds}
              onChange={(e) => setBulkDelaySeconds(e.target.value)}
              disabled={bulkRunning}
              placeholder="3"
              style={{ width: "100%" }}
            />
          </div>
          <button
            type="button"
            className="btn-primary"
            onClick={handleBulkExtraction}
            disabled={bulkRunning || !profileId}
            style={{ width: "100%", marginBottom: "6px" }}
          >
            {bulkRunning ? "Saving..." : `Save ${bulkJobCount || "10"} Jobs`}
          </button>

          {bulkRunning && (
            <div style={{ padding: "8px", background: "#f4f4f5", borderRadius: "4px", marginBottom: "6px" }}>
              <p style={{ margin: "0 0 4px", fontSize: "12px", fontWeight: 600 }}>
                Saved: {bulkSuccess}/{bulkTotal || bulkJobCount || "10"} · Processed: {bulkProcessed}
              </p>
              {bulkTotal > 0 && (
                <div style={{ width: "100%", height: "6px", background: "#e4e4e7", borderRadius: "3px", overflow: "hidden" }}>
                  <div
                    style={{
                      width: `${Math.min(100, (bulkSuccess / bulkTotal) * 100)}%`,
                      height: "100%",
                      background: "#22c55e",
                      transition: "width 0.3s",
                    }}
                  />
                </div>
              )}
              <p style={{ margin: "4px 0 0", fontSize: "11px", color: "#3f3f46" }}>
                Status: {bulkStatus}
              </p>
              {bulkSuccess > 0 && (
                <p style={{ margin: "2px 0 0", fontSize: "11px", color: "#16a34a" }}>
                  ✓ Saved: {bulkSuccess}
                </p>
              )}
            </div>
          )}

          {!bulkRunning && bulkPhase === "complete" && (
            <div style={{ padding: "8px", background: "#dcfce7", borderRadius: "4px", marginBottom: "6px" }}>
              <p style={{ margin: 0, fontSize: "12px", color: "#16a34a", fontWeight: 600 }}>
                ✓ Bulk extraction complete!
              </p>
              <p style={{ margin: "4px 0 0", fontSize: "11px", color: "#15803d" }}>
                Saved: {bulkSuccess}/{bulkTotal || bulkJobCount || "10"} · Processed: {bulkProcessed}
              </p>
            </div>
          )}
        </details>

        {error && <p className="error">{error}</p>}
        {storeSuccess && <p className="success" style={{ color: "#16a34a", fontSize: "12px" }}>{storeSuccess}</p>}
        <button
          type="button"
          className="btn-primary"
          disabled={
            storeLoading ||
            !profileId ||
            !company.trim() ||
            !title.trim() ||
            !jd.trim() ||
            !link.trim() ||
            isDuplicateJob
          }
          onClick={handleStore}
        >
          {storeLoading
            ? "Saving…"
            : isDuplicateJob
            ? "Already saved"
            : "Manual save"}
        </button>
      </form>
      {/*
      {lastResult && (
        <div className="success-row">
          <p style={{ margin: "0 0 4px", fontWeight: 600, fontSize: "12px" }}>{lastResult.company}</p>
          <button type="button" className="btn-secondary" onClick={handleDownloadResume} style={{ marginRight: "4px" }}>
            Resume
          </button>
          <button type="button" className="btn-secondary" onClick={handleDownloadCoverLetter}>
            Cover Letter
          </button>
        </div>
      )}
      */}
      {/* Chat module hidden for now */}
      {/* <div className="chat-section">...</div> */}
      <p style={{ marginTop: "6px", fontSize: "10px", color: "#71717a" }}>
        Alt+Z Com · Alt+X Title · Alt+C JD · Alt+V Link
      </p>
      <details style={{ marginTop: "8px", borderTop: "1px solid #e4e4e7", paddingTop: "8px" }} open={extensionRole === "chatgpt_worker"}>
        <summary style={{ margin: "0 0 6px", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}>
          Dual-browser Q&A Bridge
        </summary>
        <p style={{ margin: "0 0 8px", fontSize: "11px", color: "#71717a" }}>
          Use two browsers with the same extension + server URL. Bid browser submits questions; ChatGPT browser runs the worker.
        </p>
        {extensionRole === "chatgpt_worker" && (
          <p style={{ margin: "0 0 8px", fontSize: "11px", color: "#b45309" }}>
            GPT browser: open <strong>ChatGPT frames</strong> from the side panel, log in inside Session B, then Start ChatGPT worker.
          </p>
        )}
        <div style={{ marginBottom: "6px" }}>
          <label>Extension role on this browser</label>
          <select
            value={extensionRole}
            onChange={(e) => handleExtensionRoleChange(e.target.value as ExtensionRole)}
            style={{ width: "100%" }}
          >
            <option value="bid">Bid browser (job sites)</option>
            <option value="chatgpt_worker">ChatGPT worker browser</option>
          </select>
        </div>
        {extensionRole === "chatgpt_worker" && (
          <>
            <div style={{ marginBottom: "6px" }}>
              <label>Worker initial prompt (optional)</label>
              <textarea
                value={qaWorkerInitialPrompt}
                onChange={(e) => setQaWorkerInitialPrompt(e.target.value)}
                onBlur={persistQaWorkerSettings}
                rows={2}
                placeholder="Optional system-style prompt for each new ChatGPT chat"
              />
            </div>
            <div style={{ marginBottom: "6px", display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
              <div>
                <label>New chat every N answers</label>
                <input
                  type="number"
                  min={1}
                  value={qaWorkerBatchSize}
                  onChange={(e) => setQaWorkerBatchSize(e.target.value)}
                  onBlur={persistQaWorkerSettings}
                />
              </div>
              <div>
                <label>Poll delay (ms)</label>
                <input
                  type="number"
                  min={0}
                  value={qaWorkerDelayBeforePollMs}
                  onChange={(e) => setQaWorkerDelayBeforePollMs(e.target.value)}
                  onBlur={persistQaWorkerSettings}
                />
              </div>
            </div>
            <div style={{ display: "flex", gap: "6px", marginBottom: "6px" }}>
              <button
                type="button"
                className="btn-primary"
                onClick={handleStartQaWorker}
                disabled={qaWorkerRunning}
                style={{ flex: 1 }}
              >
                {qaWorkerRunning ? "Worker running..." : "Start ChatGPT worker"}
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={handleStopQaWorker}
                disabled={!qaWorkerRunning}
                style={{ flex: 1 }}
              >
                Stop worker
              </button>
            </div>
            <p style={{ margin: "0 0 6px", fontSize: "11px", color: "#3f3f46" }}>
              Status: {qaWorkerStatus} · Answered: {qaWorkerProcessed}
            </p>
            {qaLastAnswer && (
              <pre
                style={{
                  margin: "0 0 6px",
                  maxHeight: "180px",
                  overflow: "auto",
                  fontSize: "10px",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  color: "#3f3f46",
                  background: "#f4f4f5",
                  padding: "6px",
                  borderRadius: "6px",
                }}
              >
                {qaLastAnswer}
              </pre>
            )}
            {qaWorkerLastError && <p className="error">{qaWorkerLastError}</p>}
          </>
        )}
        {extensionRole === "bid" && (
          <>
            <p style={{ margin: "0 0 6px", fontSize: "11px", color: "#71717a" }}>
              Start the worker on your ChatGPT browser, then test the bridge from here.
            </p>
            <div style={{ marginBottom: "6px" }}>
              <label>Test application question</label>
              <textarea
                value={qaTestQuestion}
                onChange={(e) => setQaTestQuestion(e.target.value)}
                rows={2}
                placeholder="e.g. Describe your experience with Kubernetes"
              />
            </div>
            <button
              type="button"
              className="btn-secondary"
              onClick={handleTestQaBridge}
              disabled={qaTestLoading || !loggedIn}
              style={{ width: "100%", marginBottom: "6px" }}
            >
              {qaTestLoading ? "Waiting for ChatGPT answer..." : "Test Q&A bridge"}
            </button>
            {qaTestAnswer && (
              <p style={{ margin: 0, fontSize: "11px", color: "#15803d", whiteSpace: "pre-wrap" }}>
                Answer: {qaTestAnswer}
              </p>
            )}
          </>
        )}
      </details>
      <details style={{ marginTop: "8px", borderTop: "1px solid #e4e4e7", paddingTop: "8px" }} open={extensionRole === "bid"}>
        <summary style={{ margin: "0 0 6px", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}>
          Auto Bid (apply from data/auto/job)
        </summary>
        <p style={{ margin: "0 0 8px", fontSize: "11px", color: "#71717a" }}>
          Applies all pending jobs in the run folder, then waits for new ones. Session B on GPT board answers open questions.
        </p>
        <div style={{ marginBottom: "6px" }}>
          <label>Run folder</label>
          <input
            type="text"
            value={bidRunFolder}
            onChange={(e) => setBidRunFolder(e.target.value)}
            onBlur={persistBidSettings}
            placeholder="2026-06-19_10-27"
          />
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: "6px", marginBottom: "6px", fontSize: "11px" }}>
          <input
            type="checkbox"
            checked={bidAutoSubmit}
            onChange={(e) => setBidAutoSubmit(e.target.checked)}
          />
          Auto-submit after fill (all platforms — review first recommended)
        </label>
        <p style={{ margin: "0 0 8px", fontSize: "10px", color: "#71717a" }}>
          GPT answer conditions come from each profile in Admin → Profile.
        </p>
        <div style={{ display: "flex", gap: "6px", marginBottom: "6px" }}>
          <button
            type="button"
            className="btn-secondary"
            onClick={handleLoadBidPreview}
            disabled={!loggedIn}
            style={{ flex: 1 }}
          >
            Reload queue
          </button>
        </div>
        <div style={{ display: "flex", gap: "6px", marginBottom: "6px" }}>
          <button
            type="button"
            className="btn-primary"
            onClick={handleApplyFirstBidJob}
            disabled={bidRunning || !loggedIn || bidPreviewJobs.length === 0}
            style={{ flex: 1 }}
          >
            {bidRunning ? "Applying..." : "Apply job #1 only"}
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={handleOpenFirstBidJob}
            disabled={!loggedIn || bidPreviewJobs.length === 0}
          >
            Open link
          </button>
        </div>
        <div style={{ display: "flex", gap: "6px", marginBottom: "6px" }}>
          <button
            type="button"
            className="btn-primary"
            onClick={handleStartBidBatch}
            disabled={bidRunning || !loggedIn}
            style={{ flex: 1 }}
          >
            {bidRunning ? "Applying…" : "Apply all (watch folder)"}
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={handleStopBidBatch}
            disabled={!bidRunning}
          >
            Stop
          </button>
        </div>
        <div style={{ display: "flex", gap: "6px", marginBottom: "6px" }}>
          <button
            type="button"
            className="btn-secondary"
            onClick={handleResetFailedBidJobs}
            disabled={bidRunning || bidResetting || !loggedIn || bidFailedCount === 0}
            style={{ flex: 1 }}
          >
            {bidResetting
              ? "Resetting…"
              : bidFailedCount > 0
                ? `Reset failed (${bidFailedCount})`
                : "Reset failed"}
          </button>
        </div>
        {bidFailedCount > 0 && (
          <p style={{ margin: "0 0 6px", fontSize: "10px", color: "#b45309" }}>
            {bidFailedCount} failed job{bidFailedCount === 1 ? "" : "s"} skipped by Apply all.
            Reset sets them back to pending so they can run again.
            {bidFailedSamples.length > 0 ? ` e.g. ${bidFailedSamples.slice(0, 2).join("; ")}` : ""}
          </p>
        )}
        {!loggedIn && (
          <p style={{ margin: "0 0 6px", fontSize: "11px", color: "#b91c1c" }}>
            Log in to HereX (Base URL) to enable apply buttons.
          </p>
        )}
        {loggedIn && bidPreviewJobs.length === 0 && (
          <p style={{ margin: "0 0 6px", fontSize: "11px", color: "#b45309" }}>
            No jobs loaded — click Reload queue. Jobs live under data/auto/job/{"{runFolder}"} (e.g. 2026-06-21_15-36).
          </p>
        )}
        <p style={{ margin: "0 0 4px", fontSize: "11px", color: "#3f3f46" }}>Status: {bidStatus}</p>
        {bidGptAnswer && (
          <pre
            style={{
              margin: "0 0 6px",
              maxHeight: "220px",
              overflow: "auto",
              fontSize: "10px",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              color: "#3f3f46",
              background: "#f4f4f5",
              padding: "6px",
              borderRadius: "6px",
            }}
          >
            {bidGptAnswer}
          </pre>
        )}
        {bidLastError && (
          <p style={{ margin: "0 0 4px", fontSize: "11px", color: "#b91c1c", whiteSpace: "pre-wrap" }}>
            {bidLastError}
          </p>
        )}
        {bidPreviewJobs.length > 0 && (
          <ul style={{ margin: "4px 0 0", paddingLeft: "16px", fontSize: "10px", color: "#52525b" }}>
            {bidPreviewJobs.map((job) => (
              <li key={job.filename}>
                {job.company} · {job.platform}
                {job.pdfFilename ? "" : " · missing PDF"}
              </li>
            ))}
          </ul>
        )}
        {bidResults.length > 0 && (
          <ul style={{ margin: "6px 0 0", paddingLeft: "16px", fontSize: "10px", color: "#15803d" }}>
            {bidResults.map((r) => (
              <li key={r.filename}>
                {r.company}: {r.status}
                {r.error ? ` — ${r.error}` : ""}
                {r.pdfLog ? (
                  <div style={{ marginTop: "2px", color: "#3f3f46" }}>{r.pdfLog}</div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </details>
      <details style={{ marginTop: "8px", borderTop: "1px solid #e4e4e7", paddingTop: "8px" }}>
        <summary style={{ margin: "0 0 6px", fontSize: "12px", fontWeight: 600, cursor: "pointer", color: "#18181b" }}>
          PDF folder routing
        </summary>
        <p style={{ margin: "0 0 8px", fontSize: "11px", color: "#3f3f46", lineHeight: 1.45 }}>
          All resume PDFs go to <code style={{ color: "#18181b" }}>data/manually/{"{profile}"}/</code>
          {" "}(auto/manually split disabled).
        </p>
        <div style={{ display: "none" }}>
          {SELECTABLE_AUTO_BID_PLATFORMS.map((platform) => (
            <label key={platform}>
              <input
                type="checkbox"
                checked={autoBidPlatforms.includes(platform)}
                onChange={() => undefined}
              />
              {platform}
            </label>
          ))}
        </div>
      </details>
      <details style={{ marginTop: "8px", borderTop: "1px solid #e4e4e7", paddingTop: "8px" }}>
        <summary style={{ margin: "0 0 6px", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}>
          ChatGPT Auto Script
        </summary>
        <div style={{ marginBottom: "6px" }}>
          <label>Initial prompt for each new chat</label>
          <textarea
            value={autoInitialPrompt}
            onChange={(e) => setAutoInitialPrompt(e.target.value)}
            placeholder="Paste your initial prompt here"
            rows={3}
          />
        </div>
        <div style={{ marginBottom: "6px" }}>
          <label>Fetch next JSON API path</label>
          <input
            type="text"
            value={autoNextPath}
            onChange={(e) => setAutoNextPath(e.target.value)}
            placeholder="/api/extension/job-json/next"
          />
        </div>
        <div style={{ marginBottom: "6px" }}>
          <label>Update JSON API path</label>
          <input
            type="text"
            value={autoUpdatePath}
            onChange={(e) => setAutoUpdatePath(e.target.value)}
            placeholder="/api/extension/job-json/update"
          />
        </div>
        <div style={{ marginBottom: "6px", display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
          <div>
            <label>New chat every N items</label>
            <input type="number" min={1} value={autoBatchSize} onChange={(e) => setAutoBatchSize(e.target.value)} />
          </div>
          <div>
            <label>Delay before poll (ms)</label>
            <input
              type="number"
              min={0}
              value={autoDelayBeforePollMs}
              onChange={(e) => setAutoDelayBeforePollMs(e.target.value)}
            />
          </div>
        </div>
        <div style={{ marginBottom: "6px" }}>
          <label>Delay between jobs (ms)</label>
          <input
            type="number"
            min={0}
            value={autoDelayAfterDoneMs}
            onChange={(e) => setAutoDelayAfterDoneMs(e.target.value)}
          />
          <p style={{ margin: "4px 0 0", fontSize: "10px", color: "#a1a1aa" }}>
            After each job is saved, wait this long before sending the next JSON to ChatGPT.
          </p>
        </div>
        <div style={{ display: "flex", gap: "6px", marginBottom: "6px" }}>
          <button type="button" className="btn-secondary" onClick={openChatGptTab} style={{ flex: 1 }}>
            Open GPT board
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={runAutomation}
            disabled={autoRunning}
            style={{ flex: 1 }}
          >
            {autoRunning ? "Running..." : "Start auto"}
          </button>
        </div>
        <button type="button" className="btn-secondary" onClick={stopAutoRun} disabled={!autoRunning}>
          Stop auto
        </button>
        <p style={{ margin: "6px 0 0", fontSize: "11px", color: "#3f3f46" }}>
          Status: {autoStatus}
          {autoChatTabId != null ? ` · Tab ${autoChatTabId}` : ""}
        </p>
        <p style={{ margin: "2px 0 0", fontSize: "11px", color: "#3f3f46" }}>
          Processed: {autoProcessed} · Remaining: {autoRemaining ?? "-"}
        </p>
        {autoCurrentJsonPreview && (
          <p style={{ margin: "2px 0 0", fontSize: "10px", color: "#71717a" }}>
            Current JSON: {autoCurrentJsonPreview}
          </p>
        )}
        {autoLastCodePreview && (
          <p style={{ margin: "2px 0 0", fontSize: "10px", color: "#71717a" }}>
            Last code: {autoLastCodePreview}
          </p>
        )}
        {autoLastError && <p className="error">{autoLastError}</p>}
      </details>
      
      <details style={{ marginTop: "8px", borderTop: "1px solid #e4e4e7", paddingTop: "8px" }}>
        <summary style={{ margin: "0 0 6px", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}>
          ChatGPT Auto Update (Refine existing profiles)
        </summary>
        <p style={{ margin: "0 0 8px", fontSize: "11px", color: "#71717a" }}>
          For JSON files with complete profiles: analyze and suggest which sentences to update to fit the JD.
        </p>
        <div style={{ marginBottom: "6px" }}>
          <label>Update prompt for each new chat</label>
          <textarea
            value={autoUpdatePrompt}
            onChange={(e) => setAutoUpdatePrompt(e.target.value)}
            placeholder="Paste your update prompt here"
            rows={3}
          />
        </div>
        <div style={{ marginBottom: "6px" }}>
          <label>Fetch next JSON API path</label>
          <input
            type="text"
            value={autoUpdateNextPath}
            onChange={(e) => setAutoUpdateNextPath(e.target.value)}
            placeholder="/api/extension/job-json/next-for-update"
          />
        </div>
        <div style={{ marginBottom: "6px" }}>
          <label>Apply updates API path</label>
          <input
            type="text"
            value={autoUpdateApplyPath}
            onChange={(e) => setAutoUpdateApplyPath(e.target.value)}
            placeholder="/api/extension/job-json/apply-updates"
          />
        </div>
        <div style={{ marginBottom: "6px", display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
          <div>
            <label>New chat every N items</label>
            <input type="number" min={1} value={autoUpdateBatchSize} onChange={(e) => setAutoUpdateBatchSize(e.target.value)} />
          </div>
          <div>
            <label>Delay before poll (ms)</label>
            <input
              type="number"
              min={0}
              value={autoUpdateDelayBeforePollMs}
              onChange={(e) => setAutoUpdateDelayBeforePollMs(e.target.value)}
            />
          </div>
        </div>
        <div style={{ marginBottom: "6px" }}>
          <label>Delay between jobs (ms)</label>
          <input
            type="number"
            min={0}
            value={autoUpdateDelayAfterDoneMs}
            onChange={(e) => setAutoUpdateDelayAfterDoneMs(e.target.value)}
          />
          <p style={{ margin: "4px 0 0", fontSize: "10px", color: "#a1a1aa" }}>
            After each profile update is applied, wait this long before the next JSON.
          </p>
        </div>
        <div style={{ display: "flex", gap: "6px", marginBottom: "6px" }}>
          <button type="button" className="btn-secondary" onClick={openChatGptTab} style={{ flex: 1 }}>
            Open GPT board
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={runAutoUpdate}
            disabled={autoUpdateRunning}
            style={{ flex: 1 }}
          >
            {autoUpdateRunning ? "Running..." : "Start auto update"}
          </button>
        </div>
        <button type="button" className="btn-secondary" onClick={stopAutoUpdate} disabled={!autoUpdateRunning}>
          Stop auto update
        </button>
        <p style={{ margin: "6px 0 0", fontSize: "11px", color: "#3f3f46" }}>
          Status: {autoUpdateStatus}
          {autoUpdateChatTabId != null ? ` · Tab ${autoUpdateChatTabId}` : ""}
        </p>
        <p style={{ margin: "2px 0 0", fontSize: "11px", color: "#3f3f46" }}>
          Processed: {autoUpdateProcessed} · Remaining: {autoUpdateRemaining ?? "-"}
        </p>
        {autoUpdateCurrentJsonPreview && (
          <p style={{ margin: "2px 0 0", fontSize: "10px", color: "#71717a" }}>
            Current JSON: {autoUpdateCurrentJsonPreview}
          </p>
        )}
        {autoUpdateLastUpdatesPreview && (
          <p style={{ margin: "2px 0 0", fontSize: "10px", color: "#71717a" }}>
            Last updates: {autoUpdateLastUpdatesPreview}
          </p>
        )}
        {autoUpdateLastError && <p className="error">{autoUpdateLastError}</p>}
      </details>
    </div>
  );
}
