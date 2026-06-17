function openSidePanel(windowId: number) {
  chrome.sidePanel.open({ windowId }).catch(() => {});
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setOptions({ enabled: true, path: "sidepanel.html" }).catch(() => {});
  chrome.contextMenus.create({
    id: "openSidePanel",
    title: "Open Resume Generate",
    contexts: ["all"],
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "openSidePanel" && tab?.windowId != null) {
    openSidePanel(tab.windowId);
  }
});

chrome.action.onClicked.addListener((tab) => {
  if (tab?.windowId != null) {
    openSidePanel(tab.windowId);
  } else {
    chrome.windows.getCurrent((win) => {
      if (win?.id != null) openSidePanel(win.id);
    });
  }
});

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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.action === "startBulkJobExtraction") {
    (async () => {
      try {
        const { maxJobs = 10, profileId, templateId, baseUrl } = msg;
        if (!profileId || typeof profileId !== "string") {
          throw new Error("Select a profile before bulk extraction");
        }
        const targetSaves = Math.max(1, Math.min(100, Number.parseInt(String(maxJobs), 10) || 10));
        const searchPoolSize = Math.min(500, Math.max(targetSaves * 4, targetSaves + 25));
        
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
        
        const tabId = jobListTab[0]?.id;
        if (!tabId) throw new Error("Could not create job list tab");

        // Inject content script if needed
        try {
          await chrome.tabs.sendMessage(tabId, { action: "chatgptPing" });
        } catch {
          await chrome.scripting.executeScript({
            target: { tabId },
            files: ["content.js"],
          });
        }

        // Notify sidepanel: starting collection
        chrome.runtime.sendMessage({ 
          type: "BULK_PROGRESS", 
          phase: "collecting",
          status: "Collecting job URLs..."
        }).catch(() => {});

        // Step 2: Collect job URLs
        const collectRes = await chrome.tabs.sendMessage(tabId, { 
          action: "collectJobUrls",
          maxJobs: searchPoolSize,
        });
        
        if (!collectRes?.ok || !collectRes.jobUrls) {
          throw new Error("Failed to collect job URLs");
        }

        const jobUrls = collectRes.jobUrls as string[];
        
        chrome.runtime.sendMessage({ 
          type: "BULK_PROGRESS", 
          phase: "extracting",
          total: jobUrls.length,
          processed: 0,
          success: 0,
          status: `Found ${jobUrls.length} jobs. Saving until ${targetSaves} successful jobs...`
        }).catch(() => {});

        // Step 3: Create extraction tab
        const extractTab = await chrome.tabs.create({ url: jobUrls[0], active: false });
        if (!extractTab.id) throw new Error("Could not create extraction tab");

        const results: { success: boolean; company?: string; title?: string; error?: string; duplicate?: boolean; linkedin?: boolean }[] = [];
        let processed = 0;
        let successCount = 0;
        let skippedDuplicates = 0;
        let skippedLinkedIn = 0;

        // Step 4: Process each job — every visited job is marked "Already Applied" on JobRight
        for (const jobUrl of jobUrls) {
          if (successCount >= targetSaves) break;
          try {
            await chrome.tabs.update(extractTab.id, { url: jobUrl });
            await new Promise((resolve) => setTimeout(resolve, 2000));

            try {
              await chrome.tabs.sendMessage(extractTab.id, { action: "chatgptPing" });
            } catch {
              await chrome.scripting.executeScript({
                target: { tabId: extractTab.id },
                files: ["content.js"],
              });
              await new Promise((resolve) => setTimeout(resolve, 500));
            }

            const jobData = await chrome.tabs.sendMessage(extractTab.id, {
              action: "extractAutoFillJob",
            });

            const applicationUrl = String(jobData?.link || jobUrl).trim();
            const isLinkedIn = isLinkedInJob(applicationUrl, jobUrl);

            if (isLinkedIn) {
              skippedLinkedIn++;
              results.push({
                success: false,
                company: jobData?.company,
                title: jobData?.title,
                error: "Skipped LinkedIn job",
                linkedin: true,
              });
            } else if (jobData?.ok) {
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
                  profileId,
                  templateId: templateId || undefined,
                  skipGoogleSheet: true,
                }),
              });

              if (response.ok) {
                results.push({ success: true, company: jobData.company, title: jobData.title });
                successCount++;
              } else {
                let errorMsg = "Store failed";
                let isDuplicate = false;
                try {
                  const errorData = await response.json();
                  if (errorData.error) {
                    errorMsg = errorData.error;
                    isDuplicate = response.status === 409 || errorData.duplicate === true;
                    if (isDuplicate) {
                      skippedDuplicates++;
                    }
                  }
                } catch {
                  // Ignore JSON parse errors
                }
                results.push({
                  success: false,
                  company: jobData.company,
                  error: errorMsg,
                  duplicate: isDuplicate,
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
            await markJobAppliedOnTab(extractTab.id);
            processed++;
            chrome.runtime.sendMessage({
              type: "BULK_PROGRESS",
              phase: "extracting",
              total: jobUrls.length,
              processed,
              success: successCount,
              skipped: skippedDuplicates,
              skippedLinkedIn,
              status: `Saved ${successCount}/${targetSaves} (processed ${processed}/${jobUrls.length}, ${skippedDuplicates} duplicates, ${skippedLinkedIn} LinkedIn skipped)`,
            }).catch(() => {});
            await new Promise((resolve) => setTimeout(resolve, 1000));
          }
        }

        // Cleanup
        await chrome.tabs.remove(extractTab.id);

        chrome.runtime.sendMessage({ 
          type: "BULK_PROGRESS", 
          phase: "complete",
          total: jobUrls.length,
          processed,
          success: successCount,
          skipped: skippedDuplicates,
          skippedLinkedIn,
          status:
            successCount >= targetSaves
              ? `Complete! Saved ${successCount}/${targetSaves} (${skippedDuplicates} duplicates, ${skippedLinkedIn} LinkedIn skipped). All processed jobs marked applied on JobRight.`
              : `Stopped after ${processed} jobs. Saved ${successCount}/${targetSaves} (${skippedDuplicates} duplicates, ${skippedLinkedIn} LinkedIn skipped). Processed jobs marked applied on JobRight.`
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
