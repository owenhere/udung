chrome.runtime.onMessage.addListener(
  (
    msg: { action: string },
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response: { selection?: string }) => void
  ) => {
    if (msg.action === "getSelection") {
      const selection = window.getSelection()?.toString()?.trim() ?? "";
      sendResponse({ selection });
    }
    return true;
  }
);
