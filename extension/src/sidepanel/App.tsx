import { useEffect, useState, useCallback, useRef } from "react";
import { getBaseUrl, setBaseUrl, fetchWithAuth, checkAuth } from "../api";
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
  const [highlightStatus, setHighlightStatus] = useState("Idle");
  const [highlightNegativeCount, setHighlightNegativeCount] = useState(0);
  const [highlightPositiveCount, setHighlightPositiveCount] = useState(0);
  const [highlightHasNegativeKeywords, setHighlightHasNegativeKeywords] = useState(false);
  const [highlightHasPositiveKeywords, setHighlightHasPositiveKeywords] = useState(false);
  const autoRunningRef = useRef(false);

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
      ],
      (data) => {
        if (typeof data.autoInitialPrompt === "string") setAutoInitialPrompt(data.autoInitialPrompt);
        if (typeof data.autoNextPath === "string") setAutoNextPath(data.autoNextPath);
        if (typeof data.autoUpdatePath === "string") setAutoUpdatePath(data.autoUpdatePath);
        if (typeof data.autoBatchSize === "string") setAutoBatchSize(data.autoBatchSize);
        if (typeof data.autoDelayBeforePollMs === "string") setAutoDelayBeforePollMs(data.autoDelayBeforePollMs);
        if (typeof data.autoDelayAfterDoneMs === "string") setAutoDelayAfterDoneMs(data.autoDelayAfterDoneMs);
      }
    );
  }, []);

  useEffect(() => {
    chrome.storage.local.set({
      autoInitialPrompt,
      autoNextPath,
      autoUpdatePath,
      autoBatchSize,
      autoDelayBeforePollMs,
      autoDelayAfterDoneMs,
    });
  }, [
    autoInitialPrompt,
    autoNextPath,
    autoUpdatePath,
    autoBatchSize,
    autoDelayBeforePollMs,
    autoDelayAfterDoneMs,
  ]);

  useEffect(() => {
    autoRunningRef.current = autoRunning;
  }, [autoRunning]);

  useEffect(() => {
    const listener = (
      msg: { type: string; field?: string; value?: string },
      _sender: chrome.runtime.MessageSender
    ) => {
      if (msg.type === "PENDING_FIELD" && msg.field != null && msg.value != null) {
        if (msg.field === "company") setCompany(msg.value);
        else if (msg.field === "title") setTitle(msg.value);
        else if (msg.field === "description") setJd(msg.value);
        else if (msg.field === "link") setLink(msg.value);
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
      } else {
        setCompanyExists(false);
        setCompanyExistsInStore(false);
        setLinkExists(false);
        setProfileUsedForCompany(false);
        setProfileUsedForCompanyInStore(false);
      }
    } catch {
      setCompanyExists(false);
      setCompanyExistsInStore(false);
      setLinkExists(false);
      setProfileUsedForCompany(false);
      setProfileUsedForCompanyInStore(false);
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
          profileId: profileId || undefined,
          templateId: templateId || undefined,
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
        const nextRes = await fetchWithAuth(nextPath);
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
          timeoutMs: 240000,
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
    getChatGptTab,
    sendMessageToTab,
  ]);

  const highlightKeywordsInActiveTab = useCallback(async () => {
    const storageData = await chrome.storage.local.get([
      "highlightNegativeKeywords",
      "highlightPositiveKeywords",
    ]);
    const negativeKeywordsText =
      typeof storageData.highlightNegativeKeywords === "string" ? storageData.highlightNegativeKeywords : "";
    const positiveKeywordsText =
      typeof storageData.highlightPositiveKeywords === "string" ? storageData.highlightPositiveKeywords : "";
    const negativeKeywords = negativeKeywordsText
      .split(/[\n,]/g)
      .map((item) => item.trim())
      .filter(Boolean);
    const positiveKeywords = positiveKeywordsText
      .split(/[\n,]/g)
      .map((item) => item.trim())
      .filter(Boolean);

    setHighlightHasNegativeKeywords(negativeKeywords.length > 0);
    setHighlightHasPositiveKeywords(positiveKeywords.length > 0);

    if (!negativeKeywords.length && !positiveKeywords.length) {
      setHighlightStatus("No keywords configured in options.");
      setHighlightNegativeCount(0);
      setHighlightPositiveCount(0);
      return;
    }

    setHighlightStatus("Scanning active tab...");
    setHighlightNegativeCount(0);
    setHighlightPositiveCount(0);
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tabId = tabs[0]?.id;
      if (tabId == null) {
        setHighlightStatus("No active tab found.");
        return;
      }

      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId },
        args: [negativeKeywords, positiveKeywords],
        func: (negativeKeywordsArg: string[], positiveKeywordsArg: string[]) => {
          const MARK_ATTR = "data-rg-keyword-highlight";
          const TYPE_ATTR = "data-rg-keyword-type";

          const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

          const isElementVisible = (el: Element): boolean => {
            let current: Element | null = el;
            while (current) {
              const style = window.getComputedStyle(current);
              if (style.display === "none") return false;
              if (style.visibility === "hidden" || style.visibility === "collapse") return false;
              if (Number.parseFloat(style.opacity || "1") === 0) return false;
              current = current.parentElement;
            }
            return el.getClientRects().length > 0;
          };

          const clearExistingHighlights = () => {
            const oldHighlights = document.querySelectorAll(`span[${MARK_ATTR}="1"]`);
            for (const node of oldHighlights) {
              const parent = node.parentNode;
              if (!parent) continue;
              parent.replaceChild(document.createTextNode(node.textContent || ""), node);
              parent.normalize();
            }
          };

          const keywordTypeByText: Record<string, "negative" | "positive"> = {};
          for (const keyword of positiveKeywordsArg) {
            const normalized = keyword.trim().toLowerCase();
            if (!normalized) continue;
            keywordTypeByText[normalized] = "positive";
          }
          for (const keyword of negativeKeywordsArg) {
            const normalized = keyword.trim().toLowerCase();
            if (!normalized) continue;
            keywordTypeByText[normalized] = "negative";
          }

          const normalizedKeywords = Object.keys(keywordTypeByText);
          if (!normalizedKeywords.length) {
            return { ok: false, error: "No keywords provided." };
          }

          clearExistingHighlights();

          const regex = new RegExp(
            normalizedKeywords
              .sort((a, b) => b.length - a.length)
              .map((k) => escapeRegExp(k))
              .join("|"),
            "gi"
          );

          const textNodes: Text[] = [];
          const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
              if (!node.textContent || !node.textContent.trim()) return NodeFilter.FILTER_REJECT;
              const parent = node.parentElement;
              if (!parent) return NodeFilter.FILTER_REJECT;
              if (parent.closest("script,style,noscript,textarea,option,input,select")) {
                return NodeFilter.FILTER_REJECT;
              }
              if (!isElementVisible(parent)) return NodeFilter.FILTER_REJECT;
              return NodeFilter.FILTER_ACCEPT;
            },
          });

          while (walker.nextNode()) {
            textNodes.push(walker.currentNode as Text);
          }

          let negativeCount = 0;
          let positiveCount = 0;
          for (const textNode of textNodes) {
            const original = textNode.textContent || "";
            regex.lastIndex = 0;
            if (!regex.test(original)) continue;

            const fragment = document.createDocumentFragment();
            regex.lastIndex = 0;
            let cursor = 0;
            let match = regex.exec(original);
            while (match) {
              const start = match.index;
              const matchedText = match[0];
              if (start > cursor) {
                fragment.appendChild(document.createTextNode(original.slice(cursor, start)));
              }
              const span = document.createElement("span");
              span.setAttribute(MARK_ATTR, "1");
              const keywordType = keywordTypeByText[matchedText.toLowerCase()] ?? "positive";
              span.setAttribute(TYPE_ATTR, keywordType);
              span.style.backgroundColor = keywordType === "negative" ? "#ef4444" : "#22c55e";
              span.style.color = "#ffffff";
              span.textContent = matchedText;
              fragment.appendChild(span);
              if (keywordType === "negative") negativeCount += 1;
              else positiveCount += 1;
              cursor = start + matchedText.length;
              match = regex.exec(original);
            }
            if (cursor < original.length) {
              fragment.appendChild(document.createTextNode(original.slice(cursor)));
            }

            const parent = textNode.parentNode;
            if (parent) {
              parent.replaceChild(fragment, textNode);
            }
          }

          return { ok: true, negativeCount, positiveCount };
        },
      });

      if (!result?.ok) {
        setHighlightStatus(result?.error || "Failed to scan page.");
        setHighlightNegativeCount(0);
        setHighlightPositiveCount(0);
        return;
      }

      const negativeCount = typeof result.negativeCount === "number" ? result.negativeCount : 0;
      const positiveCount = typeof result.positiveCount === "number" ? result.positiveCount : 0;
      setHighlightNegativeCount(negativeCount);
      setHighlightPositiveCount(positiveCount);
      setHighlightStatus("Done");
    } catch (err) {
      setHighlightStatus(err instanceof Error ? err.message : "Failed to highlight keywords.");
      setHighlightNegativeCount(0);
      setHighlightPositiveCount(0);
    }
  }, []);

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
        <div style={{ marginBottom: "6px" }}>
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
          <label>JD *</label>
          <textarea
            value={jd}
            onChange={(e) => setJd(e.target.value)}
            required
            placeholder="Job description"
            rows={3}
          />
        </div>
        <div style={{ marginBottom: "6px" }}>
          <label>Link</label>
          <input
            type="url"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            placeholder="Job link"
            style={{
              borderColor: linkExists ? "#dc2626" : undefined,
              borderWidth: linkExists ? 2 : undefined,
            }}
          />
        </div>
        {error && <p className="error">{error}</p>}
        {/* Generate Resume button hidden for now */}
        {/* <button type="submit" className="btn-primary" disabled={loading}>...</button> */}
        <button
          type="button"
          className="btn-primary"
          disabled={storeLoading}
          onClick={handleStore}
        >
          {storeLoading ? "Storing…" : "Store to app"}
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
      <div style={{ marginTop: "8px", marginBottom: "6px", display: "flex", alignItems: "center", gap: "6px" }}>
        <button
          type="button"
          className="btn-secondary"
          onClick={highlightKeywordsInActiveTab}
          style={{ padding: "3px 8px", fontSize: "11px" }}
        >
          Check
        </button>
        <span style={{ fontSize: "11px", color: "#3f3f46" }}>
          {highlightStatus === "Done" ? (
            <>
              {highlightHasNegativeKeywords && (
                <>
                  Negative: <span style={{ color: "#dc2626", fontWeight: 600 }}>{highlightNegativeCount}</span>
                </>
              )}
              {highlightHasNegativeKeywords && highlightHasPositiveKeywords ? ", " : ""}
              {highlightHasPositiveKeywords && (
                <>
                  Positive: <span style={{ color: "#16a34a", fontWeight: 600 }}>{highlightPositiveCount}</span>
                </>
              )}
            </>
          ) : (
            <>{highlightStatus}</>
          )}
        </span>
      </div>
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
    </div>
  );
}
