function enableSidePanel() {
  chrome.sidePanel.setOptions({ enabled: true, path: "sidepanel.html" }).catch(() => {});
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

chrome.runtime.onInstalled.addListener(() => {
  enableSidePanel();
});

enableSidePanel();

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== "captureJobTab") return;
  void (async () => {
    try {
      const tabId = typeof msg.tabId === "number" ? msg.tabId : null;
      let windowId: number | undefined;
      if (tabId != null) {
        const tab = await chrome.tabs.update(tabId, { active: true });
        windowId = tab?.windowId;
        await new Promise((resolve) => setTimeout(resolve, 450));
      }
      if (windowId == null) {
        const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        windowId = active?.windowId;
      }
      const dataUrl = await chrome.tabs.captureVisibleTab(windowId, {
        format: "jpeg",
        quality: 72,
      });
      sendResponse({ ok: true, dataUrl });
    } catch (e) {
      sendResponse({
        ok: false,
        error: e instanceof Error ? e.message : "Could not capture the job screen",
      });
    }
  })();
  return true;
});
