import { mindungApi, bg, escapeHtml, showFlash } from "../api-client.js";
import { createStatusPoll } from "../components/status-poll.js";
import { simpleProgressCard } from "../components/progress-card.js";

export function mount(root) {
  let alive = true;
  /** @type {{ _id: string, name: string, prompt: string, default?: boolean }[]} */
  let prompts = [];

  root.innerHTML = `
    <h1>Resume worker</h1>
    <p class="sub">
      Watches <code>data/job-json</code> · Generate or Update via ChatGPT Session A ·
      then <code>import-one</code> into <code>data/auto/.../queue</code>.
    </p>
    <div class="grid2">
      <div class="field-block">
        <label class="field" for="resumeMode">Mode</label>
        <select id="resumeMode">
          <option value="generate">Generate</option>
          <option value="update">Update</option>
        </select>
      </div>
      <div class="grid3">
        <div class="field-block">
          <label class="field" for="newChatEvery">New chat every N</label>
          <input type="number" id="newChatEvery" min="1" max="100" value="10" style="width:100%" />
        </div>
        <div class="field-block">
          <label class="field" for="delayBeforePoll">Delay before poll (ms)</label>
          <input type="number" id="delayBeforePoll" min="0" step="100" value="2000" style="width:100%" />
        </div>
        <div class="field-block">
          <label class="field" for="delayBetweenJobs">Delay between jobs (ms)</label>
          <input type="number" id="delayBetweenJobs" min="0" step="100" value="1200" style="width:100%" />
        </div>
      </div>
    </div>
    <div class="field-block">
      <label class="field" for="promptSelect">Admin prompt</label>
      <div class="bar" style="margin-top:6px">
        <select id="promptSelect" style="flex:1;min-width:0">
          <option value="">Loading prompts…</option>
        </select>
        <button type="button" id="btnRefreshPrompts">Refresh</button>
      </div>
      <p class="hint" style="margin-top:6px">
        From Admin → Prompt Management. Names with “generate” / “update” are auto-picked by mode.
      </p>
    </div>
    <div class="field-block">
      <label class="field" for="initialPrompt">Initial / master prompt</label>
      <textarea id="initialPrompt" placeholder="Select an admin prompt above…"></textarea>
    </div>
    <div class="bar">
      <button type="button" class="primary" id="btnResumeStart">Start resume worker</button>
      <button type="button" class="danger" id="btnResumeStop" disabled>Stop</button>
    </div>
    <div class="progress" id="resumeProgress"></div>
    <p class="hint">
      Open <strong>ChatGPT frames</strong> once and log in. Workers attach the Chrome debugger
      (same pattern as Interviewly) so ChatGPT can stay in a background tab — no focus stealing.
    </p>
  `;

  function pickIdForMode(mode) {
    if (mode === "update") {
      const named = prompts.find((p) => /update/i.test(p.name));
      if (named) return named._id;
    } else {
      const named = prompts.find((p) => /generat/i.test(p.name));
      if (named) return named._id;
    }
    const def = prompts.find((p) => p.default) || prompts[0];
    return def?._id || "";
  }

  function applyPromptId(id) {
    const select = root.querySelector("#promptSelect");
    const ta = root.querySelector("#initialPrompt");
    if (!select || !ta) return;
    if (id) select.value = id;
    const p = prompts.find((x) => x._id === select.value);
    ta.value = p?.prompt || "";
  }

  function renderPromptOptions() {
    const select = root.querySelector("#promptSelect");
    if (!select) return;
    if (!prompts.length) {
      select.innerHTML = `<option value="">No prompts — add some in Admin → Prompt Management</option>`;
      return;
    }
    select.innerHTML = prompts
      .map((p) => {
        const label = `${p.name}${p.default ? " (default)" : ""}`;
        return `<option value="${escapeHtml(p._id)}">${escapeHtml(label)}</option>`;
      })
      .join("");
    applyPromptId(pickIdForMode(root.querySelector("#resumeMode")?.value || "generate"));
  }

  async function loadPrompts() {
    const list = await mindungApi("/api/extension/prompts");
    if (!alive) return;
    prompts = Array.isArray(list) ? list : [];
    renderPromptOptions();
    showFlash("ok", `Loaded ${prompts.length} prompt(s) from admin.`);
  }

  function render(run) {
    if (!alive) return;
    const p = run?.progress;
    const box = root.querySelector("#resumeProgress");
    const startBtn = root.querySelector("#btnResumeStart");
    const stopBtn = root.querySelector("#btnResumeStop");
    if (!box || !startBtn || !stopBtn) return;
    if (!run && !p) {
      box.innerHTML = "";
    } else {
      box.innerHTML = simpleProgressCard(`Resume · ${p?.mode || ""}`, [
        `${run?.running ? "Running" : "Idle"} · OK ${p?.succeeded ?? 0} · Fail ${p?.failed ?? 0} · Depth ${p?.queueDepth ?? "—"} · ${p?.currentFile || ""}`,
        p?.status || "",
      ]);
    }
    startBtn.disabled = !!run?.running;
    stopBtn.disabled = !run?.running;
  }

  const poll = createStatusPoll(
    () => bg("resumeStatus"),
    (data) => render(data.run)
  );

  // Instant UI update when SW broadcasts stop/progress.
  const onRuntime = (msg) => {
    if (msg?.type === "RESUME_PROGRESS") {
      render({
        running: !!msg.progress?.running,
        stopRequested: false,
        progress: msg.progress,
      });
    }
  };
  chrome.runtime.onMessage.addListener(onRuntime);

  root.querySelector("#promptSelect").addEventListener("change", () => {
    applyPromptId(root.querySelector("#promptSelect").value);
  });

  root.querySelector("#resumeMode").addEventListener("change", () => {
    applyPromptId(pickIdForMode(root.querySelector("#resumeMode").value));
  });

  root.querySelector("#btnRefreshPrompts").addEventListener("click", () => {
    loadPrompts().catch((e) => showFlash("err", e.message));
  });

  root.querySelector("#btnResumeStart").addEventListener("click", async () => {
    try {
      showFlash();
      const initialPrompt = root.querySelector("#initialPrompt").value.trim();
      if (!initialPrompt) {
        showFlash("err", "Select an admin prompt first.");
        return;
      }
      await bg("startResumeWorker", {
        mode: root.querySelector("#resumeMode").value,
        initialPrompt,
        newChatEvery: Number(root.querySelector("#newChatEvery").value) || 10,
        delayMsBeforePoll: Number(root.querySelector("#delayBeforePoll").value) || 2000,
        delayMsBetweenJobs: Number(root.querySelector("#delayBetweenJobs").value) || 1200,
      });
      showFlash("ok", "Resume worker started.");
      poll.refresh();
    } catch (e) {
      showFlash("err", e.message);
    }
  });

  root.querySelector("#btnResumeStop").addEventListener("click", async () => {
    await bg("stopResumeWorker");
    poll.refresh();
  });

  loadPrompts().catch((e) => {
    if (alive) {
      const select = root.querySelector("#promptSelect");
      if (select) select.innerHTML = `<option value="">Failed to load prompts</option>`;
      showFlash("err", e.message);
    }
  });

  return () => {
    alive = false;
    poll.dispose();
    chrome.runtime.onMessage.removeListener(onRuntime);
  };
}
