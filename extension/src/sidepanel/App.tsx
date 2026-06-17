import { useEffect, useState, useCallback, useRef } from "react";
import { getBaseUrl, setBaseUrl, fetchWithAuth, checkAuth } from "../api";
import { isLinkedInJobLink } from "../job-utils";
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
}

interface AutoUpdateResponse {
  success: boolean;
  error?: string;
}

export default function App() {
  const [baseUrl, setBaseUrlState] = useState("");
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);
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
  const isLinkedInLink = isLinkedInJobLink(link);
  // const [chatQuestions, setChatQuestions] = useState("");
  // const [chatQAList, setChatQAList] = useState<{ q: string; a: string }[]>([]);
  // const [chatLoading, setChatLoading] = useState(false);
  const [storeLoading, setStoreLoading] = useState(false);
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

  const clearForm = useCallback(() => {
    setCompany("");
    setAbout("");
    setTitle("");
    setJd("");
    setLink("");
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
    const ok = await checkAuth();
    setLoggedIn(ok);
    if (ok) {
      const [profRes, tplRes] = await Promise.all([
        fetchWithAuth("/api/profiles"),
        fetchWithAuth("/api/templates"),
      ]);
      if (profRes.ok) {
        const data = await profRes.json();
        setProfiles(data);
        if (data.length && !profileId) setProfileId(data[0]._id);
      }
      if (tplRes.ok) {
        const data = await tplRes.json();
        setTemplates(data);
        if (data.length && !templateId) setTemplateId(data[0]._id);
      }
    }
  }, [profileId, templateId]);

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
      ],
      (data) => {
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
    if (!profileId) {
      setError("Select a profile before storing.");
      return;
    }
    if (!company.trim() || !title.trim() || !jd.trim() || !link.trim()) {
      setError("Com, Title, JD, and Link are required.");
      return;
    }
    if (isDuplicateJob) {
      setError("This company is already saved for the selected profile (in DB or job JSON).");
      return;
    }
    if (isLinkedInJobLink(link.trim())) {
      setError("LinkedIn jobs cannot be stored.");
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
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError((data as { error?: string }).error ?? "Store failed");
        return;
      }
      setCompany("");
      setAbout("");
      setTitle("");
      setJd("");
      setLink("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Store failed");
    } finally {
      setStoreLoading(false);
    }
  };

  const sendMessageToTab = useCallback(async (tabId: number, message: unknown) => {
    const response = await chrome.tabs.sendMessage(tabId, message);
    return response as Record<string, unknown>;
  }, []);

  const buildNextPathWithExclusions = useCallback((basePath: string, excludedStoredAt: Set<string>) => {
    if (excludedStoredAt.size === 0) return basePath;
    const param = encodeURIComponent(Array.from(excludedStoredAt).join(","));
    return `${basePath}${basePath.includes("?") ? "&" : "?"}excludeStoredAt=${param}`;
  }, []);

  const getChatGptTab = useCallback(async (): Promise<chrome.tabs.Tab | null> => {
    const tabs = await chrome.tabs.query({});
    const match = tabs.find((t) => {
      const url = t.url ?? "";
      return /^https:\/\/(chatgpt\.com|chat\.openai\.com)\//i.test(url);
    });
    return match ?? null;
  }, []);

  const openChatGptTab = useCallback(async () => {
    const tab = await chrome.tabs.create({ url: "https://chatgpt.com/" });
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

  const runAutomation = useCallback(async () => {
    autoRunningRef.current = true;
    setAutoRunning(true);
    setAutoLastError("");
    setAutoStatus("Finding chatgpt.com tab...");

    const nextPath = autoNextPath.trim();
    const updatePath = autoUpdatePath.trim();
    const batchSize = Math.max(1, Number.parseInt(autoBatchSize, 10) || 10);
    const delayBeforePoll = Math.max(0, Number.parseInt(autoDelayBeforePollMs, 10) || 2000);
    const delayAfterDone = Math.max(0, Number.parseInt(autoDelayAfterDoneMs, 10) || 1200);
    let processedInCurrentChat = 0;
    const failedStoredAt = new Set<string>();

    try {
      let tab = await getChatGptTab();
      if (!tab?.id) {
        setAutoStatus("Opening chatgpt.com...");
        tab = await chrome.tabs.create({ url: "https://chatgpt.com/" });
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      if (!tab?.id) {
        throw new Error("Unable to open chatgpt.com tab.");
      }

      setAutoChatTabId(tab.id);
      setAutoStatus("Checking content script...");
      let ping: { ok: boolean; isChatGpt?: boolean; error?: string };
      try {
        ping = (await sendMessageToTab(tab.id, {
          action: "chatgptPing",
        })) as { ok: boolean; isChatGpt?: boolean; error?: string };
      } catch {
        setAutoStatus("Injecting content script...");
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ["content.js"],
        });
        ping = (await sendMessageToTab(tab.id, {
          action: "chatgptPing",
        })) as { ok: boolean; isChatGpt?: boolean; error?: string };
      }
      if (!ping?.ok || !ping.isChatGpt) {
        throw new Error(ping?.error || "Content script is not available on chatgpt.com tab.");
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
            setAutoStatus("Creating new chat...");
            const newChatRes = (await sendMessageToTab(tab.id, {
              action: "chatgptNewChat",
              initialPrompt: autoInitialPrompt,
              delayMsAfterCreate: 1500,
              timeoutMs: 90000,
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
            delayMsAfterDone: delayAfterDone,
            timeoutMs: 600000,
          })) as { ok: boolean; code?: string; error?: string };

          if (!submitRes.ok) throw new Error(submitRes.error || "Failed to submit prompt.");

          const codeText = (submitRes.code || "").trim();
          setAutoLastCodePreview(codeText.slice(0, 300));
          if (!codeText) {
            setAutoStatus("No code returned, skipping update...");
            await new Promise((resolve) => setTimeout(resolve, 500));
            continue;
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

          processedInCurrentChat += 1;
          setAutoProcessed((value) => value + 1);
          setAutoStatus("Processed one JSON");
        } catch (itemErr) {
          const itemErrorMessage = itemErr instanceof Error ? itemErr.message : "Failed to process item.";
          if (currentStoredAt) failedStoredAt.add(currentStoredAt);
          setAutoLastError(itemErrorMessage);
          setAutoStatus("Skipped one failed JSON and continuing...");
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
    setAutoUpdateStatus("Finding chatgpt.com tab...");

    const nextPath = autoUpdateNextPath.trim();
    const applyPath = autoUpdateApplyPath.trim();
    const batchSize = Math.max(1, Number.parseInt(autoUpdateBatchSize, 10) || 10);
    const delayBeforePoll = Math.max(0, Number.parseInt(autoUpdateDelayBeforePollMs, 10) || 2000);
    const delayAfterDone = Math.max(0, Number.parseInt(autoUpdateDelayAfterDoneMs, 10) || 1200);
    let processedInCurrentChat = 0;
    const failedStoredAt = new Set<string>();

    try {
      let tab = await getChatGptTab();
      if (!tab?.id) {
        setAutoUpdateStatus("Opening chatgpt.com...");
        tab = await chrome.tabs.create({ url: "https://chatgpt.com/" });
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      if (!tab?.id) {
        throw new Error("Unable to open chatgpt.com tab.");
      }

      setAutoUpdateChatTabId(tab.id);
      setAutoUpdateStatus("Checking content script...");
      let ping: { ok: boolean; isChatGpt?: boolean; error?: string };
      try {
        ping = (await sendMessageToTab(tab.id, {
          action: "chatgptPing",
        })) as { ok: boolean; isChatGpt?: boolean; error?: string };
      } catch {
        setAutoUpdateStatus("Injecting content script...");
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ["content.js"],
        });
        ping = (await sendMessageToTab(tab.id, {
          action: "chatgptPing",
        })) as { ok: boolean; isChatGpt?: boolean; error?: string };
      }
      if (!ping?.ok || !ping.isChatGpt) {
        throw new Error(ping?.error || "Content script is not available on chatgpt.com tab.");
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
            setAutoUpdateStatus("Creating new chat...");
            const newChatRes = (await sendMessageToTab(tab.id, {
              action: "chatgptNewChat",
              initialPrompt: autoUpdatePrompt,
              delayMsAfterCreate: 1500,
              timeoutMs: 90000,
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
            delayMsAfterDone: delayAfterDone,
            timeoutMs: 600000,
          })) as { ok: boolean; code?: string; error?: string };

          if (!submitRes.ok) throw new Error(submitRes.error || "Failed to submit prompt.");

          const updatesText = (submitRes.code || "").trim();
          setAutoUpdateLastUpdatesPreview(updatesText.slice(0, 300));
          if (!updatesText) {
            setAutoUpdateStatus("No updates returned, skipping...");
            await new Promise((resolve) => setTimeout(resolve, 500));
            continue;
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

          processedInCurrentChat += 1;
          setAutoUpdateProcessed((value) => value + 1);
          setAutoUpdateStatus("Processed one JSON");
        } catch (itemErr) {
          const itemErrorMessage = itemErr instanceof Error ? itemErr.message : "Failed to process item.";
          if (currentStoredAt) failedStoredAt.add(currentStoredAt);
          setAutoUpdateLastError(itemErrorMessage);
          setAutoUpdateStatus("Skipped one failed JSON and continuing...");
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
    sendMessageToTab,
  ]);

  const handleBulkExtraction = useCallback(async () => {
    if (!profileId) {
      setError("Please select a profile first");
      return;
    }
    
    const jobCount = Math.max(1, Math.min(100, Number.parseInt(bulkJobCount, 10) || 10));
    
    setBulkRunning(true);
    setBulkPhase("starting");
    setBulkStatus("Starting bulk save...");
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
        baseUrl: baseUrl.trim() || "http://localhost:3000"
      });
      
      if (!response?.ok) {
        throw new Error(response?.error || "Bulk extraction failed");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Bulk extraction failed");
      setBulkRunning(false);
      setBulkStatus("Failed");
    }
  }, [profileId, templateId, baseUrl, bulkJobCount]);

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
        <h2 style={{ margin: "0 0 12px", fontSize: "16px" }}>Resume Generate</h2>
        <label>App URL</label>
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
            <p style={{ margin: "8px 0", fontSize: "13px", color: "#71717a" }}>
              Log in to the app in a tab, then click below.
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
      <h2 style={{ margin: "0 0 6px", fontSize: "13px" }}>Resume Generate</h2>
      <p style={{ margin: "0 0 8px", fontSize: "11px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px" }}>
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
              borderColor: linkExists || isLinkedInLink ? "#dc2626" : undefined,
              borderWidth: linkExists || isLinkedInLink ? 2 : undefined,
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
      
      <details style={{ marginTop: "8px", borderTop: "1px solid #e4e4e7", paddingTop: "8px" }}>
        <summary style={{ margin: "0 0 6px", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}>
          🚀 Bulk Job Extraction (JobRight)
        </summary>
        <p style={{ margin: "0 0 8px", fontSize: "11px", color: "#71717a" }}>
          Searches JobRight until your target number of non-duplicate jobs are saved. Skips LinkedIn jobs. Every job visited is marked &quot;Already Applied&quot; on JobRight so it won&apos;t appear in the next search.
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
                    transition: "width 0.3s"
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
      
          </button>
          {autoFillStatus && <span>{autoFillStatus}</span>}
        </div>
        {error && <p className="error">{error}</p>}
        {/* Generate Resume button hidden for now */}
        {/* <button type="submit" className="btn-primary" disabled={loading}>...</button> */}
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
            isDuplicateJob ||
            isLinkedInLink
          }
          onClick={handleStore}
        >
          {storeLoading
            ? "Storing…"
            : isLinkedInLink
            ? "LinkedIn — not saved"
            : isDuplicateJob
            ? "Already saved"
            : "Store to app"}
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
          <label>Delay after complete (ms)</label>
          <input
            type="number"
            min={0}
            value={autoDelayAfterDoneMs}
            onChange={(e) => setAutoDelayAfterDoneMs(e.target.value)}
          />
        </div>
        <div style={{ display: "flex", gap: "6px", marginBottom: "6px" }}>
          <button type="button" className="btn-secondary" onClick={openChatGptTab} style={{ flex: 1 }}>
            Open chatgpt.com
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
          <label>Delay after complete (ms)</label>
          <input
            type="number"
            min={0}
            value={autoUpdateDelayAfterDoneMs}
            onChange={(e) => setAutoUpdateDelayAfterDoneMs(e.target.value)}
          />
        </div>
        <div style={{ display: "flex", gap: "6px", marginBottom: "6px" }}>
          <button type="button" className="btn-secondary" onClick={openChatGptTab} style={{ flex: 1 }}>
            Open chatgpt.com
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
