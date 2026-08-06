import { openChatGptFrames, chatGptFramesTabOpen } from "../api-client.js";

export function mount(root) {
  let alive = true;
  root.innerHTML = `
    <div class="chatgpt-view">
      <div class="chatgpt-toolbar">
        <div>
          <h1 style="margin:0 0 4px">ChatGPT frames</h1>
          <p class="hint" style="margin:0">
            Real <code>chatgpt.com</code> iframes in the extension. GPT board Session A = resume · Session B = bid QA.
          </p>
        </div>
        <button type="button" class="primary" id="btnOpenFrames">Open ChatGPT frames</button>
      </div>
      <div class="card" style="max-width:640px;margin:16px 0;padding:16px">
        <ol style="margin:0;padding-left:1.2rem;line-height:1.6">
          <li>Click <strong>Open ChatGPT frames</strong>.</li>
          <li>Log into ChatGPT in either iframe (cookies are shared).</li>
          <li>Keep that tab open while Resume / Auto-bid workers run on <strong>GPT board</strong>.</li>
        </ol>
        <p id="cgStatus" class="hint" style="margin:12px 0 0"></p>
      </div>
    </div>
  `;

  const statusEl = root.querySelector("#cgStatus");

  async function refresh() {
    if (!alive) return;
    try {
      const framesOpen = await chatGptFramesTabOpen();
      if (statusEl) {
        statusEl.textContent = framesOpen
          ? "Frames tab is open."
          : "Frames tab is closed — open it before starting workers.";
      }
      window.dispatchEvent(
        new CustomEvent("chatgpt-status", { detail: { framesOpen } })
      );
    } catch (e) {
      if (statusEl) statusEl.textContent = e instanceof Error ? e.message : String(e);
    }
  }

  root.querySelector("#btnOpenFrames")?.addEventListener("click", () => {
    openChatGptFrames()
      .then(() => refresh())
      .catch((e) => {
        if (statusEl) statusEl.textContent = e.message || String(e);
      });
  });

  refresh();
  return () => {
    alive = false;
  };
}
