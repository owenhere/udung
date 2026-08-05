import { bg, showFlash } from "../api-client.js";
import { createStatusPoll } from "../components/status-poll.js";
import { simpleProgressCard } from "../components/progress-card.js";

export function mount(root) {
  let alive = true;
  root.innerHTML = `
    <h1>Auto-bid</h1>
    <p class="sub">
      Only <code>data/auto/job/queue</code> + matching PDFs. ChatGPT Session B answers QA.
      Runs entirely in the extension (no jobright-runner).
    </p>
    <div class="grid3">
      <div class="field-block">
        <label class="field" for="bidLimit">Limit</label>
        <input type="number" id="bidLimit" min="1" max="50" value="5" style="width:100%" />
      </div>
      <div class="field-block">
        <label class="field" for="bidRunFolder">Run folder</label>
        <input type="text" id="bidRunFolder" value="queue" style="width:100%" />
      </div>
      <div class="field-block">
        <label class="field">&nbsp;</label>
        <div class="check-row">
          <input type="checkbox" id="bidUseChatGpt" checked />
          <label for="bidUseChatGpt">Use ChatGPT for answers</label>
        </div>
        <div class="check-row">
          <input type="checkbox" id="bidAutoSubmit" />
          <label for="bidAutoSubmit">Auto-submit</label>
        </div>
      </div>
    </div>
    <div class="field-block">
      <label class="field" for="promptConditions">Bid prompt conditions (batch override)</label>
      <textarea id="promptConditions" placeholder="Optional — appended for all jobs. Prefer setting per-profile conditions in Admin → Profile."></textarea>
      <p class="hint" style="margin-top:6px">
        Each job uses that profile&apos;s <strong>Bid prompt conditions</strong> from admin.
        This box is only an extra/global override.
      </p>
    </div>
    <div class="bar">
      <button type="button" class="primary" id="btnBidStart">Start auto-bid</button>
      <button type="button" class="danger" id="btnBidStop" disabled>Stop</button>
    </div>
    <div class="progress" id="bidProgress"></div>
    <p class="hint">Keep this dashboard open — Session B is on the Resume page (parked in background on other tabs).</p>
  `;

  function render(run) {
    if (!alive) return;
    const p = run?.progress;
    const box = root.querySelector("#bidProgress");
    const startBtn = root.querySelector("#btnBidStart");
    const stopBtn = root.querySelector("#btnBidStop");
    if (!box || !startBtn || !stopBtn) return;
    if (!run && !p) {
      box.innerHTML = "";
    } else {
      const results = Array.isArray(p?.results) ? p.results : [];
      const ok = results.filter((r) => r.status === "ok" || r.ok).length;
      const fail = results.filter((r) => r.status === "fail" || r.error).length;
      box.innerHTML = simpleProgressCard("Auto-bid", [
        `${run?.running || p?.running ? "Running" : "Idle"} · OK ${ok} · Fail ${fail} · ${p?.currentJob?.company || p?.status || ""}`,
        p?.status || p?.lastError || "",
      ]);
    }
    const running = !!(run?.running || p?.running);
    startBtn.disabled = running;
    stopBtn.disabled = !running;
  }

  const poll = createStatusPoll(
    () => bg("bidDashboardStatus"),
    (data) => render(data.run)
  );

  root.querySelector("#btnBidStart").addEventListener("click", async () => {
    try {
      showFlash();
      await bg("startDashboardBid", {
        runFolder: root.querySelector("#bidRunFolder").value.trim() || "queue",
        limit: Number(root.querySelector("#bidLimit").value) || 5,
        autoSubmit: root.querySelector("#bidAutoSubmit").checked,
        useChatGpt: root.querySelector("#bidUseChatGpt").checked,
        promptConditions: root.querySelector("#promptConditions").value,
      });
      showFlash("ok", "Auto-bid started.");
      poll.refresh();
    } catch (e) {
      showFlash("err", e.message);
    }
  });

  root.querySelector("#btnBidStop").addEventListener("click", async () => {
    await bg("stopDashboardBid");
    poll.refresh();
  });

  return () => {
    alive = false;
    poll.dispose();
  };
}
