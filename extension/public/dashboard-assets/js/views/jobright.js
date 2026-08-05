import { mindungApi, bg, escapeHtml, showFlash } from "../api-client.js";
import { createStatusPoll } from "../components/status-poll.js";
import { jobRightProgressHtml } from "../components/progress-card.js";

export function mount(root) {
  let alive = true;
  const state = {
    profiles: [],
    drafts: {},
    run: null,
  };

  root.innerHTML = `
    <h1>JobRight save</h1>
    <p class="sub">
      Uses your <strong>logged-in</strong> JobRight Chrome tab (one account).
      Select Mindung profiles to match/save into <code>data/job-json</code>. Runs selected profiles sequentially.
    </p>
    <div class="bar">
      <button type="button" class="primary" id="jr-refresh">Refresh profiles</button>
      <button type="button" class="primary" id="jr-start">Start selected</button>
      <button type="button" class="danger" id="jr-stop" disabled>Stop</button>
    </div>
    <table>
      <thead>
        <tr>
          <th></th><th>Profile</th><th>Roles</th>
          <th>Save #</th><th>Delay (s)</th>
        </tr>
      </thead>
      <tbody id="jr-tbody"></tbody>
    </table>
    <div class="progress" id="jr-progress"></div>
    <p class="hint">Open jobright.ai and stay logged in before Start.</p>
  `;

  function captureDrafts() {
    root.querySelectorAll('input[type="checkbox"][data-id]').forEach((cb) => {
      const id = cb.getAttribute("data-id");
      if (!id) return;
      const targetEl = root.querySelector(`input[data-target="${id}"]`);
      const delayEl = root.querySelector(`input[data-delay="${id}"]`);
      state.drafts[id] = {
        checked: cb.checked,
        target: targetEl?.value || "10",
        delay: delayEl?.value || "3",
      };
    });
  }

  function renderProfiles() {
    if (!alive) return;
    captureDrafts();
    const tbody = root.querySelector("#jr-tbody");
    if (!tbody) return;
    tbody.innerHTML = "";
    for (const p of state.profiles) {
      const tr = document.createElement("tr");
      const roles = (p.roles || []).join(", ") || "—";
      const draft = state.drafts[p.id];
      const checked = draft ? draft.checked : p.useForJobSave !== false;
      tr.innerHTML = `
        <td><input type="checkbox" data-id="${escapeHtml(p.id)}" ${checked ? "checked" : ""} /></td>
        <td>
          <div><strong>${escapeHtml(p.name)}</strong></div>
          <div class="meta">${escapeHtml(p.email || "")}</div>
          ${p.useForJobSave === false ? '<span class="tag off">useForJobSave off</span>' : ""}
        </td>
        <td>${escapeHtml(roles)}</td>
        <td><input type="number" min="1" max="100" value="${escapeHtml(draft?.target || "10")}" data-target="${escapeHtml(p.id)}" /></td>
        <td><input type="number" min="0" max="60" step="0.5" value="${escapeHtml(draft?.delay || "3")}" data-delay="${escapeHtml(p.id)}" /></td>
      `;
      tbody.appendChild(tr);
    }
  }

  function renderRun() {
    if (!alive) return;
    const box = root.querySelector("#jr-progress");
    const startBtn = root.querySelector("#jr-start");
    const stopBtn = root.querySelector("#jr-stop");
    if (!box || !startBtn || !stopBtn) return;
    box.innerHTML = jobRightProgressHtml(state.run);
    startBtn.disabled = !!state.run?.running;
    stopBtn.disabled = !state.run?.running;
  }

  async function loadProfiles() {
    showFlash();
    const data = await mindungApi("/api/profiles");
    if (!alive) return;
    const list = Array.isArray(data) ? data : data.profiles || [];
    state.profiles = list.map((p) => ({
      id: String(p._id || p.id),
      name: p.profile?.info?.name || p.name || p._id,
      email: p.profile?.info?.email || p.email || "",
      roles: p.roles || [],
      useForJobSave: p.useForJobSave,
    }));
    renderProfiles();
  }

  function profileById(id) {
    return state.profiles.find((p) => p.id === id);
  }

  async function startRun() {
    try {
      showFlash();
      const jobs = [];
      root.querySelectorAll('input[type="checkbox"][data-id]').forEach((cb) => {
        if (!cb.checked) return;
        const id = cb.getAttribute("data-id");
        const p = profileById(id);
        const targetEl = root.querySelector(`input[data-target="${id}"]`);
        const delayEl = root.querySelector(`input[data-delay="${id}"]`);
        jobs.push({
          profileId: id,
          profileName: p?.name || id,
          targetSaves: Number(targetEl?.value) || 10,
          delaySeconds: Number(delayEl?.value) || 3,
        });
      });
      if (!jobs.length) {
        showFlash("err", "Select at least one profile.");
        return;
      }
      await bg("startJobRightRun", { jobs });
      showFlash("ok", "JobRight run started.");
      poll.refresh();
    } catch (e) {
      showFlash("err", e.message);
    }
  }

  async function stopRun() {
    await bg("stopJobRightRun");
    poll.refresh();
  }

  const poll = createStatusPoll(
    () => bg("jobRightStatus"),
    (data) => {
      state.run = data.run;
      renderRun();
    }
  );

  root.querySelector("#jr-refresh").addEventListener("click", () =>
    loadProfiles().catch((e) => showFlash("err", e.message))
  );
  root.querySelector("#jr-start").addEventListener("click", startRun);
  root.querySelector("#jr-stop").addEventListener("click", stopRun);

  loadProfiles().catch((e) => {
    if (alive) showFlash("err", e.message);
  });

  return () => {
    alive = false;
    poll.dispose();
  };
}
