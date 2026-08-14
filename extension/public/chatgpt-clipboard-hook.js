(() => {
  if (window.__herexClipHook) return;
  window.__herexClipHook = true;
  const orig = navigator.clipboard.writeText.bind(navigator.clipboard);
  navigator.clipboard.writeText = async (text) => {
    const value = String(text || "");
    window.dispatchEvent(new CustomEvent("herex-chatgpt-copy", { detail: value }));
    try {
      return await orig(value);
    } catch {
      return undefined;
    }
  };
})();
