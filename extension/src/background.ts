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
