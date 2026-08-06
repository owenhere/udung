import {
  herexApi,
  escapeHtml,
  showFlash,
  getHerexBaseUrl,
  setHerexBaseUrl,
} from "../api-client.js";

export function mount(root) {
  let alive = true;
  root.innerHTML = `
    <h1>Settings</h1>
    <p class="sub">
      Stand-alone extension — talks to the <strong>HereX</strong> Next.js app with your browser login.
      No separate runner process required.
    </p>
    <div class="field-block" style="max-width:480px">
      <label class="field" for="herexUrl">HereX app URL</label>
      <div class="bar" style="margin-top:6px">
        <input type="url" id="herexUrl" style="flex:1;min-width:0" placeholder="http://localhost:3000" />
        <button type="button" class="primary" id="btnSaveUrl">Save</button>
      </div>
    </div>
    <ul class="settings-list" id="settingsList"></ul>
    <p class="hint">
      Log in at the HereX URL in Chrome so the extension can use your session cookie.
      JobRight uses your logged-in jobright.ai tab. ChatGPT Session A/B live on
      <strong>GPT board</strong> in this dashboard (no separate ChatGPT page).
    </p>
  `;

  async function loadUrl() {
    const input = root.querySelector("#herexUrl");
    if (input) input.value = await getHerexBaseUrl();
  }

  async function load() {
    const list = root.querySelector("#settingsList");
    if (!list) return;
    const base = await getHerexBaseUrl();
    let profileCount = "—";
    let promptCount = "—";
    let auth = "not logged in";
    try {
      const profiles = await herexApi("/api/profiles");
      profileCount = String(Array.isArray(profiles) ? profiles.length : 0);
      auth = "ok";
    } catch {
      auth = "failed";
    }
    try {
      const prompts = await herexApi("/api/extension/prompts");
      promptCount = String(Array.isArray(prompts) ? prompts.length : 0);
    } catch {
      // ignore
    }
    const rows = [
      ["HereX URL", base],
      ["Session", auth],
      ["Profiles", profileCount],
      ["Admin prompts", promptCount],
    ];
    if (!alive) return;
    list.innerHTML = rows
      .map(
        ([k, v]) =>
          `<li><span class="k">${escapeHtml(k)}</span><span class="v">${escapeHtml(v)}</span></li>`
      )
      .join("");
  }

  root.querySelector("#btnSaveUrl")?.addEventListener("click", async () => {
    const input = root.querySelector("#herexUrl");
    try {
      const url = await setHerexBaseUrl(input?.value?.trim() || "");
      showFlash("ok", `HereX URL saved: ${url}`);
      await load();
    } catch (e) {
      showFlash("err", e.message);
    }
  });

  loadUrl();
  load().catch((e) => {
    if (alive) showFlash("err", e.message);
  });
  return () => {
    alive = false;
  };
}
