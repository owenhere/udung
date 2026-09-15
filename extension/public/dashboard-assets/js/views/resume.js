import { herexApi, bg, escapeHtml, showFlash } from "../api-client.js";
import { createStatusPoll } from "../components/status-poll.js";
import { simpleProgressCard } from "../components/progress-card.js";

/** GPT board right panel: Resume worker + Auto-bid. Frames live in dashboard.html (left). */
export function mount(root) {
  let alive = true;
  /** @type {{ _id: string, name: string, prompt: string, default?: boolean }[]} */
  let prompts = [];

  root.innerHTML = `
    <div class="resume-settings">
      <h1>GPT board</h1>
      <p class="sub">
        Session A = resume · Session B = bid QA.
        Sidepanel can start Auto Bid in another browser while this page answers via GPT.
      </p>

      <section class="gpt-board-section">
        <h2 class="gpt-board-section-title">Resume worker</h2>
        <p class="hint" style="margin-top:0">
          Session A · <code>data/job-json</code> → ChatGPT → <code>import-one</code>.
        </p>

        <div class="field-block">
          <label class="field" for="resumeMode">Mode</label>
          <select id="resumeMode" style="width:100%">
            <option value="" selected>Select mode…</option>
            <option value="generate">Generate</option>
            <option value="update">Update</option>
          </select>
        </div>

        <div class="field-block">
          <label class="field" for="newChatEvery">New chat every N jobs</label>
          <input type="number" id="newChatEvery" min="1" max="100" value="10" style="width:100%" />
        </div>
        <div class="field-block">
          <label class="field" for="delayBeforePoll">Delay before poll (ms)</label>
          <input type="number" id="delayBeforePoll" min="0" step="100" value="2000" style="width:100%" />
          <p class="hint" style="margin-top:4px">Use ≥2000ms. Very low values often scrape the previous reply.</p>
        </div>
        <div class="field-block">
          <label class="field" for="delayBetweenJobs">Delay between jobs (ms)</label>
          <input type="number" id="delayBetweenJobs" min="0" step="100" value="1200" style="width:100%" />
        </div>

        <div class="field-block routing-box" style="padding:10px;border:1px solid #d4d4d8;border-radius:8px;background:#f4f4f5;color:#18181b">
          <label class="field routing-label" style="display:flex;align-items:center;gap:8px;cursor:pointer;color:#18181b;font-weight:600">
            <input type="checkbox" id="routeToAuto" checked />
            Move matching platforms to <strong style="color:#09090b">Auto</strong> folder
          </label>
          <p class="hint routing-hint" style="margin-top:6px;color:#3f3f46">
            Off = all jobs go to <code style="color:#18181b">data/manually/{profile}/</code>.
            On = checked platforms go to <code style="color:#18181b">data/auto/</code>; unchecked → manually.
          </p>
          <div id="autoPlatformChecks" style="margin-top:8px;display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;font-size:13px;color:#18181b;font-weight:500">
            <label style="color:#18181b;display:flex;align-items:center;gap:6px"><input type="checkbox" data-platform="lever" /> lever</label>
            <label style="color:#18181b;display:flex;align-items:center;gap:6px"><input type="checkbox" data-platform="greenhouse" checked /> greenhouse</label>
            <label style="color:#18181b;display:flex;align-items:center;gap:6px"><input type="checkbox" data-platform="ashby" checked /> ashby</label>
            <label style="color:#18181b;display:flex;align-items:center;gap:6px"><input type="checkbox" data-platform="rippling" checked /> rippling</label>
            <label style="color:#18181b;display:flex;align-items:center;gap:6px"><input type="checkbox" data-platform="workable" checked /> workable</label>
            <label style="color:#18181b;display:flex;align-items:center;gap:6px"><input type="checkbox" data-platform="jobdiva" checked /> jobdiva</label>
            <label style="color:#18181b;display:flex;align-items:center;gap:6px"><input type="checkbox" data-platform="applytojob" checked /> applytojob</label>
            <label style="color:#18181b;display:flex;align-items:center;gap:6px"><input type="checkbox" data-platform="gem" checked /> gem</label>
          </div>
        </div>

        <div class="field-block">
          <label class="field" for="promptSelect">Admin prompt</label>
          <div class="bar" style="margin-top:6px">
            <select id="promptSelect" style="flex:1;min-width:0">
              <option value="">Loading prompts…</option>
            </select>
            <button type="button" id="btnRefreshPrompts">↻</button>
          </div>
          <p class="hint" style="margin-top:6px">
            Admin → Prompt Management. Names with “generate” / “update” auto-match mode.
          </p>
        </div>

        <div class="field-block">
          <label class="field" for="initialPrompt">Initial / master prompt</label>
          <textarea id="initialPrompt" placeholder="Select an admin prompt…"></textarea>
        </div>

        <div class="bar">
          <button type="button" class="primary" id="btnResumeStart">Start</button>
          <button type="button" class="danger" id="btnResumeStop" disabled>Stop</button>
        </div>
        <div class="progress" id="resumeProgress"></div>

        <div class="field-block" style="margin-top:12px;padding:10px;border:1px solid #e4e4e7;border-radius:8px;background:#fafafa">
          <label class="field">Failed / stuck job-json</label>
          <p class="hint" style="margin-top:4px">
            Counts only <code>failed</code>, stuck <code>generated</code>, or files with <code>_lastError</code>.
            Normal <code>pending_generation</code> is not counted — those are ready for Start.
            Reset clears errors and sets status to <code>pending_generation</code> (count → 0).
          </p>
          <p class="hint" id="failedJobJsonCount" style="margin-top:6px">Failed/stuck: —</p>
          <div class="bar" style="margin-top:8px">
            <button type="button" id="btnRefreshFailedJobJson">Refresh count</button>
            <button type="button" class="primary" id="btnResetFailedJobJson">Reset failed</button>
          </div>
          <p class="hint" id="failedJobJsonStatus" style="margin-top:6px"></p>
        </div>

        <p class="hint">
          Log into ChatGPT in Session A on the left. Keep this dashboard tab focused while the worker runs
          (no debugger mode).
        </p>
      </section>

      <section class="gpt-board-section">
        <h2 class="gpt-board-section-title">Bid QA · Session B</h2>
        <p class="hint" style="margin-top:0">
          Listens for application questions from the <strong>sidepanel Auto Bid</strong> browser and answers them in Session B.
          Does <strong>not</strong> open job sites — start apply only from the sidepanel.
        </p>
        <div class="field-block">
          <label class="field" for="qaChatEvery">New chat every N applies</label>
          <input type="number" id="qaChatEvery" min="1" max="100" value="10" style="width:100%" />
          <p class="hint" style="margin-top:4px">
            After this many apply QA batches in one ChatGPT chat, Session B opens a new chat.
          </p>
        </div>
        <p class="hint">
          GPT answer conditions come from each profile in Admin → Profile.
        </p>
        <div class="bar">
          <button type="button" class="primary" id="btnQaStart">Start Session B listener</button>
          <button type="button" class="danger" id="btnQaStop" disabled>Stop</button>
        </div>
        <div class="progress" id="qaProgress"></div>
        <p class="hint">Keep Session B logged in on the left while the sidepanel apply browser runs.</p>

        <div class="field-block" style="margin-top:12px;padding:10px;border:1px solid #e4e4e7;border-radius:8px;background:#fafafa">
          <label class="field">Failed auto apply</label>
          <p class="hint" style="margin-top:4px">
            Jobs marked <code>failed</code> are skipped by Apply all. Reset sets them back to
            <code>pending</code> so the sidepanel can apply them again.
          </p>
          <p class="hint" id="failedBidJobCount" style="margin-top:6px">Failed apply: —</p>
          <div class="bar" style="margin-top:8px">
            <button type="button" id="btnRefreshFailedBidJobs">Refresh count</button>
            <button type="button" class="primary" id="btnResetFailedBidJobs">Reset failed</button>
          </div>
          <p class="hint" id="failedBidJobStatus" style="margin-top:6px"></p>
        </div>
      </section>
    </div>
  `;

  function pickIdForMode(mode) {
    if (!mode) return "";
    if (mode === "update") {
      const named = prompts.find((p) => /update/i.test(p.name));
      if (named) return named._id;
    } else if (mode === "generate") {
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
    select.innerHTML =
      `<option value="">Select a prompt…</option>` +
      prompts
        .map((p) => {
          const label = `${p.name}${p.default ? " (default)" : ""}`;
          return `<option value="${escapeHtml(p._id)}">${escapeHtml(label)}</option>`;
        })
        .join("");
    const mode = root.querySelector("#resumeMode")?.value || "";
    if (mode) applyPromptId(pickIdForMode(mode));
    else {
      select.value = "";
      const ta = root.querySelector("#initialPrompt");
      if (ta) ta.value = "";
    }
  }

  async function loadPrompts() {
    const list = await herexApi("/api/extension/prompts");
    if (!alive) return;
    prompts = Array.isArray(list) ? list : [];
    renderPromptOptions();
    showFlash("ok", `Loaded ${prompts.length} prompt(s) from admin.`);
  }

  function renderResume(run) {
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
        p?.lastError ? `Last error: ${p.lastError}` : "",
      ].filter(Boolean));
    }
    startBtn.disabled = !!run?.running;
    stopBtn.disabled = !run?.running;
  }

  function renderQa(state) {
    if (!alive) return;
    const box = root.querySelector("#qaProgress");
    const startBtn = root.querySelector("#btnQaStart");
    const stopBtn = root.querySelector("#btnQaStop");
    if (!box || !startBtn || !stopBtn) return;
    const phase = state?.phase || "";
    // Worker uses idle/claimed while actively listening — those are still "running".
    const running =
      phase === "starting" ||
      phase === "running" ||
      phase === "processing" ||
      phase === "claimed" ||
      phase === "idle";
    const status = state?.status || (running ? "Listening…" : "Idle");
    const processed = typeof state?.processed === "number" ? state.processed : 0;
    const inChat = typeof state?.inChat === "number" ? state.inChat : null;
    const chatEvery = typeof state?.chatEvery === "number" ? state.chatEvery : null;
    const chatLine =
      inChat != null && chatEvery != null
        ? `This chat ${inChat}/${chatEvery}`
        : chatEvery != null
          ? `New chat every ${chatEvery}`
          : "";
    box.innerHTML = simpleProgressCard("Bid QA · Session B", [
      `${running ? "Listening" : "Idle"} · Answered ${processed}${chatLine ? ` · ${chatLine}` : ""}${phase ? ` · ${phase}` : ""}`,
      status,
      state?.lastError ? `Last error: ${state.lastError}` : "",
    ].filter(Boolean));
    if (state?.lastAnswer) {
      box.insertAdjacentHTML(
        "beforeend",
        `<pre class="meta" style="margin-top:8px;max-height:220px;overflow:auto;white-space:pre-wrap;word-break:break-word">${escapeHtml(state.lastAnswer)}</pre>`
      );
    }
    startBtn.disabled = running;
    stopBtn.disabled = !running;
  }

  const resumePoll = createStatusPoll(
    () => bg("resumeStatus"),
    (data) => renderResume(data.run)
  );

  const onRuntime = (msg) => {
    if (msg?.type === "RESUME_PROGRESS") {
      renderResume({
        running: !!msg.progress?.running,
        stopRequested: false,
        progress: msg.progress,
      });
    }
    if (msg?.type === "QA_WORKER_PROGRESS") {
      const phase = typeof msg.phase === "string" ? msg.phase : "";
      renderQa({
        phase,
        status: typeof msg.status === "string" ? msg.status : "",
        processed: typeof msg.processed === "number" ? msg.processed : undefined,
        inChat: typeof msg.inChat === "number" ? msg.inChat : undefined,
        chatEvery: typeof msg.chatEvery === "number" ? msg.chatEvery : undefined,
        lastAnswer:
          typeof msg.lastAnswer === "string"
            ? msg.lastAnswer
            : typeof msg.lastAnswerPreview === "string"
              ? msg.lastAnswerPreview
              : undefined,
        lastError:
          typeof msg.lastError === "string"
            ? msg.lastError
            : phase === "error" && typeof msg.status === "string"
              ? msg.status
              : undefined,
      });
    }
  };
  chrome.runtime.onMessage.addListener(onRuntime);

  root.querySelector("#promptSelect").addEventListener("change", () => {
    applyPromptId(root.querySelector("#promptSelect").value);
  });

  root.querySelector("#resumeMode").addEventListener("change", () => {
    const mode = root.querySelector("#resumeMode").value;
    if (!mode) {
      const select = root.querySelector("#promptSelect");
      const ta = root.querySelector("#initialPrompt");
      if (select) select.value = "";
      if (ta) ta.value = "";
      return;
    }
    applyPromptId(pickIdForMode(mode));
  });

  root.querySelector("#btnRefreshPrompts").addEventListener("click", () => {
    loadPrompts().catch((e) => showFlash("err", e.message));
  });

  const DEFAULT_AUTO_PLATFORMS = [
    "greenhouse",
    "ashby",
    "rippling",
    "workable",
    "jobdiva",
    "applytojob",
    "gem",
  ];

  function readRoutingSettings() {
    const routeToAuto = root.querySelector("#routeToAuto")?.checked !== false;
    const autoPlatforms = [];
    root.querySelectorAll("#autoPlatformChecks input[data-platform]").forEach((el) => {
      if (el.checked) autoPlatforms.push(el.getAttribute("data-platform"));
    });
    return {
      routeToAuto,
      autoPlatforms: autoPlatforms.length ? autoPlatforms : [...DEFAULT_AUTO_PLATFORMS],
    };
  }

  function applyRoutingSettings(data) {
    const routeEl = root.querySelector("#routeToAuto");
    if (routeEl && typeof data.routeJobsToAuto === "boolean") {
      routeEl.checked = data.routeJobsToAuto;
    }
    const selected = Array.isArray(data.autoBidPlatforms)
      ? data.autoBidPlatforms.map(String)
      : DEFAULT_AUTO_PLATFORMS;
    const set = new Set(selected);
    root.querySelectorAll("#autoPlatformChecks input[data-platform]").forEach((el) => {
      const p = el.getAttribute("data-platform");
      el.checked = set.has(p);
    });
    syncPlatformChecksEnabled();
  }

  function syncPlatformChecksEnabled() {
    const on = root.querySelector("#routeToAuto")?.checked !== false;
    const box = root.querySelector("#autoPlatformChecks");
    if (box) {
      box.style.opacity = on ? "1" : "0.7";
      box.style.color = "#18181b";
    }
    box?.querySelectorAll("input").forEach((el) => {
      el.disabled = !on;
    });
    box?.querySelectorAll("label").forEach((el) => {
      el.style.color = "#18181b";
    });
  }

  function persistRoutingSettings() {
    const { routeToAuto, autoPlatforms } = readRoutingSettings();
    chrome.storage.local.set({
      routeJobsToAuto: routeToAuto,
      autoBidPlatforms: autoPlatforms,
    });
  }

  chrome.storage.local.get(["routeJobsToAuto", "autoBidPlatforms"], (data) => {
    if (!alive) return;
    applyRoutingSettings(data || {});
  });

  root.querySelector("#routeToAuto")?.addEventListener("change", () => {
    syncPlatformChecksEnabled();
    persistRoutingSettings();
  });
  root.querySelectorAll("#autoPlatformChecks input[data-platform]").forEach((el) => {
    el.addEventListener("change", persistRoutingSettings);
  });

  root.querySelector("#btnResumeStart").addEventListener("click", async () => {
    try {
      showFlash();
      const mode = root.querySelector("#resumeMode").value;
      if (mode !== "generate" && mode !== "update") {
        showFlash("err", "Select a mode (Generate or Update) first.");
        return;
      }
      const initialPrompt = root.querySelector("#initialPrompt").value.trim();
      if (!initialPrompt) {
        showFlash("err", "Select an admin prompt first.");
        return;
      }
      persistRoutingSettings();
      const routing = readRoutingSettings();
      await bg("startResumeWorker", {
        mode,
        initialPrompt,
        newChatEvery: Number(root.querySelector("#newChatEvery").value) || 10,
        delayMsBeforePoll: Number(root.querySelector("#delayBeforePoll").value) || 2000,
        delayMsBetweenJobs: Number(root.querySelector("#delayBetweenJobs").value) || 1200,
        routeToAuto: routing.routeToAuto,
        autoPlatforms: routing.autoPlatforms,
      });
      showFlash(
        "ok",
        routing.routeToAuto
          ? `Resume worker started (Auto: ${routing.autoPlatforms.join(", ")}).`
          : "Resume worker started (all → Manually)."
      );
      resumePoll.refresh();
    } catch (e) {
      showFlash("err", e.message);
    }
  });

  root.querySelector("#btnResumeStop").addEventListener("click", async () => {
    await bg("stopResumeWorker");
    resumePoll.refresh();
  });

  async function refreshFailedJobJsonCount() {
    const countEl = root.querySelector("#failedJobJsonCount");
    const statusEl = root.querySelector("#failedJobJsonStatus");
    try {
      const data = await herexApi("/api/extension/job-json/reset-failed");
      const count = typeof data.count === "number" ? data.count : 0;
      const by = data.byStatus && typeof data.byStatus === "object" ? data.byStatus : {};
      const parts = [];
      if (by.failed) parts.push(`${by.failed} failed`);
      if (by.generated) parts.push(`${by.generated} stuck generated`);
      if (by.other) parts.push(`${by.other} with error`);
      if (countEl) {
        const detail = parts.length ? ` (${parts.join(", ")})` : "";
        const samples = Array.isArray(data.samples) && data.samples.length
          ? ` · e.g. ${data.samples.slice(0, 3).join(", ")}`
          : "";
        countEl.textContent = `Failed/stuck: ${count}${detail}${samples}`;
      }
      return count;
    } catch (e) {
      if (countEl) countEl.textContent = "Failed/stuck: (error)";
      if (statusEl) statusEl.textContent = e instanceof Error ? e.message : String(e);
      return null;
    }
  }

  root.querySelector("#btnRefreshFailedJobJson")?.addEventListener("click", async () => {
    const statusEl = root.querySelector("#failedJobJsonStatus");
    if (statusEl) statusEl.textContent = "Refreshing…";
    const count = await refreshFailedJobJsonCount();
    if (statusEl && count != null) {
      statusEl.textContent =
        count > 0
          ? `${count} failed/stuck file(s) need Reset before retry.`
          : "No failed/stuck files (pending_generation is ready for Start).";
    }
  });

  root.querySelector("#btnResetFailedJobJson")?.addEventListener("click", async () => {
    const startBtn = root.querySelector("#btnResumeStart");
    const resetBtn = root.querySelector("#btnResetFailedJobJson");
    const statusEl = root.querySelector("#failedJobJsonStatus");
    if (startBtn?.disabled) {
      showFlash("err", "Stop the resume worker before resetting failed files.");
      return;
    }
    try {
      showFlash();
      if (resetBtn) resetBtn.disabled = true;
      if (statusEl) statusEl.textContent = "Resetting failed/stuck job-json files…";
      const data = await herexApi("/api/extension/job-json/reset-failed", { method: "POST" });
      const n = typeof data.resetCount === "number" ? data.resetCount : 0;
      await refreshFailedJobJsonCount();
      if (statusEl) {
        statusEl.textContent =
          n > 0
            ? `Reset ${n} file(s) to pending_generation. Select mode and Start to retry.`
            : "No failed/stuck job-json files to reset.";
      }
      showFlash("ok", n > 0 ? `Reset ${n} file(s).` : "Nothing to reset.");
    } catch (e) {
      if (statusEl) statusEl.textContent = e instanceof Error ? e.message : String(e);
      showFlash("err", e instanceof Error ? e.message : String(e));
    } finally {
      if (resetBtn) resetBtn.disabled = false;
    }
  });

  void refreshFailedJobJsonCount();

  root.querySelector("#btnQaStart").addEventListener("click", async () => {
    try {
      showFlash();
      const chatEvery = Math.max(
        1,
        Math.min(100, Number(root.querySelector("#qaChatEvery").value) || 10)
      );
      root.querySelector("#qaChatEvery").value = String(chatEvery);
      const stored = await chrome.storage.local.get(["qaWorkerInitialPrompt"]);
      await chrome.storage.local.set({ qaWorkerBatchSize: String(chatEvery) });
      const res = await bg("startChatGptWorker", {
        initialPrompt:
          typeof stored.qaWorkerInitialPrompt === "string" ? stored.qaWorkerInitialPrompt : "",
        batchSize: chatEvery,
        delayBeforePollMs: 2000,
        delayAfterDoneMs: 1200,
      });
      renderQa({
        phase: "starting",
        status: res?.alreadyRunning
          ? "Session B listener already running…"
          : "Starting Session B listener…",
        processed: 0,
        inChat: 0,
        chatEvery,
      });
      showFlash(
        "ok",
        res?.alreadyRunning
          ? `Session B listener already running · new chat every ${chatEvery} apply(s).`
          : `Session B listener started · new chat every ${chatEvery} apply(s).`
      );
    } catch (e) {
      showFlash("err", e.message);
    }
  });

  // Restore saved "new chat every N"
  chrome.storage.local.get(["qaWorkerBatchSize"]).then((stored) => {
    if (!alive) return;
    const input = root.querySelector("#qaChatEvery");
    if (!input) return;
    const n = Number.parseInt(String(stored.qaWorkerBatchSize ?? 10), 10);
    if (Number.isFinite(n) && n >= 1) input.value = String(Math.min(100, n));
  });

  root.querySelector("#qaChatEvery")?.addEventListener("change", () => {
    const chatEvery = Math.max(
      1,
      Math.min(100, Number(root.querySelector("#qaChatEvery").value) || 10)
    );
    root.querySelector("#qaChatEvery").value = String(chatEvery);
    chrome.storage.local.set({ qaWorkerBatchSize: String(chatEvery) });
  });

  root.querySelector("#btnQaStop").addEventListener("click", async () => {
    await bg("stopChatGptWorker");
    const chatEvery = Math.max(
      1,
      Math.min(100, Number(root.querySelector("#qaChatEvery")?.value) || 10)
    );
    renderQa({ phase: "stopped", status: "Stopped", processed: 0, inChat: 0, chatEvery });
  });

  async function refreshFailedBidJobCount() {
    const countEl = root.querySelector("#failedBidJobCount");
    const statusEl = root.querySelector("#failedBidJobStatus");
    try {
      const data = await herexApi("/api/extension/bid-jobs?limit=100&skipSubmitted=false");
      const jobs = Array.isArray(data.jobs) ? data.jobs : [];
      const failedJobs = jobs.filter((job) => job.bidStatus === "failed");
      const count =
        typeof data.failedCount === "number" && data.failedCount > 0
          ? data.failedCount
          : failedJobs.length;
      const samplesFromJobs = failedJobs.slice(0, 3).map((job) => {
        const err = job.bidError ? ` — ${String(job.bidError).slice(0, 80)}` : "";
        return `${job.company}${err}`;
      });
      const samples = Array.isArray(data.failedSamples) && data.failedSamples.length
        ? ` · e.g. ${data.failedSamples.slice(0, 3).join(", ")}`
        : samplesFromJobs.length
          ? ` · e.g. ${samplesFromJobs.join(", ")}`
          : "";
      if (countEl) countEl.textContent = `Failed apply: ${count}${samples}`;
      return count;
    } catch (e) {
      if (countEl) countEl.textContent = "Failed apply: (error)";
      if (statusEl) statusEl.textContent = e instanceof Error ? e.message : String(e);
      return null;
    }
  }

  root.querySelector("#btnRefreshFailedBidJobs")?.addEventListener("click", async () => {
    const statusEl = root.querySelector("#failedBidJobStatus");
    if (statusEl) statusEl.textContent = "Refreshing…";
    const count = await refreshFailedBidJobCount();
    if (statusEl && count != null) {
      statusEl.textContent =
        count > 0
          ? `${count} failed apply job(s). Reset then Apply all from the sidepanel.`
          : "No failed apply jobs.";
    }
  });

  root.querySelector("#btnResetFailedBidJobs")?.addEventListener("click", async () => {
    const resetBtn = root.querySelector("#btnResetFailedBidJobs");
    const statusEl = root.querySelector("#failedBidJobStatus");
    try {
      showFlash();
      if (resetBtn) resetBtn.disabled = true;
      if (statusEl) statusEl.textContent = "Resetting failed apply jobs…";
      const data = await herexApi("/api/extension/bid-jobs/reset-failed", { method: "POST" });
      const n = typeof data.resetCount === "number" ? data.resetCount : 0;
      await refreshFailedBidJobCount();
      if (statusEl) {
        statusEl.textContent =
          n > 0
            ? `Reset ${n} job(s) to pending. Use sidepanel Apply all to retry.`
            : "No failed apply jobs to reset.";
      }
      showFlash("ok", n > 0 ? `Reset ${n} apply job(s).` : "Nothing to reset.");
    } catch (e) {
      if (statusEl) statusEl.textContent = e instanceof Error ? e.message : String(e);
      showFlash("err", e instanceof Error ? e.message : String(e));
    } finally {
      if (resetBtn) resetBtn.disabled = false;
    }
  });

  void refreshFailedBidJobCount();

  renderQa({ phase: "stopped", status: "Idle", processed: 0, inChat: 0, chatEvery: 10 });

  // Sync Start/Stop with background if listener is already active (e.g. after reload).
  bg("qaWorkerStatus")
    .then((data) => {
      if (!alive) return;
      const chatEvery = Math.max(
        1,
        Math.min(100, Number(root.querySelector("#qaChatEvery")?.value) || 10)
      );
      if (data?.running) {
        renderQa({
          phase: "running",
          status: "Session B listener already running…",
          processed: 0,
          inChat: 0,
          chatEvery,
        });
      }
    })
    .catch(() => {});

  loadPrompts().catch((e) => {
    if (alive) {
      const select = root.querySelector("#promptSelect");
      if (select) select.innerHTML = `<option value="">Failed to load prompts</option>`;
      showFlash("err", e.message);
    }
  });

  return () => {
    alive = false;
    resumePoll.dispose();
    chrome.runtime.onMessage.removeListener(onRuntime);
  };
}
