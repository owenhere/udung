/** MV3 offscreen page — write the system clipboard in one shot for ChatGPT paste. */
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.action !== "offscreenWriteClipboard") return;

  const text = typeof msg.text === "string" ? msg.text : "";
  if (!text) {
    sendResponse({ ok: false, error: "Empty text" });
    return false;
  }

  navigator.clipboard.writeText(text).then(
    () => sendResponse({ ok: true, chars: text.length }),
    (err) =>
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      })
  );
  return true;
});
