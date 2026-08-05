import { mindungApi, bg, escapeHtml, showFlash } from "../api-client.js";
import { createStatusPoll } from "../components/status-poll.js";
import { jobRightProgressHtml } from "../components/progress-card.js";

export function mount(root) {
  let alive = true;
  const state = {
    profiles: [],
    /** @type {Record<string, { profileId: string, profileName: string, savedAt: string, cookieCount: number }>} */
    sessions: {},
    drafts: {},
    run: null,
  };

  root.innerHTML = `
    <h1>JobRight save</h1>
    <p class="sub">
      Each Mindung profile needs its <strong>own JobRight login</strong>.
      Connect → log in → <strong>Save session</strong>, then select profiles to save into <code>data/job-json</code>.
      Runs sequentially (cookie swap per profile).
    </p>
    <div class="bar">
      <button type="button" class="primary" id="jr-refresh">Refresh profiles</button>
      <button type="button" class="primary" id="jr-start">Start selected</button>
      <button type="button" class="danger" id="jr-stop" disabled>Stop</button>
    </div>
    <table>
      <thead>
        <tr>
          <th></th><th>Profile</th><th>Roles</th><th>Session</th>
          <th>Save #</th><th>Delay (s)</th><th>Actions</th>
        </tr>
      </thead>
      <tbody id="jr-tbody"></tbody>
    </table>
    <div class="progress" id="jr-progress"></div>
    <p class="hint">
      Connect opens jobright.ai. Log into that person’s JobRight account, then Save session.
      Start only works for profiles with a saved session.
    </p>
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

  function sessionFor(id) {
    return state.sessions[id] || null;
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
      const sess = sessionFor(p.id);
      const connected = Boolean(sess && sess.cookieCount > 0);
      const defaultChecked = draft ? draft.checked : p.useForJobSave !== false && connected;
      const checked = connected && defaultChecked;
      const savedLabel = connected
        ? `Connected · ${new Date(sess.savedAt).toLocaleString()}`
        : "Not connected";
      tr.innerHTML = `
        <td>
          <input type="checkbox" data-id="${escapeHtml(p.id)}"
            ${checked ? "checked" : ""} ${connected ? "" : "disabled"} />
        </td>
        <td>
          <div><strong>${escapeHtml(p.name)}</strong></div>
          <div class="meta">${escapeHtml(p.email || "")}</div>
          ${p.useForJobSave === false ? '<span class="tag off">useForJobSave off</span>' : ""}
        </td>
        <td>${escapeHtml(roles)}</td>
        <td>
          <span class="tag ${connected ? "on" : "off"}">${escapeHtml(savedLabel)}</span>
        </td>
        <td><input type="number" min="1" max="100" value="${escapeHtml(draft?.target || "10")}" data-target="${escapeHtml(p.id)}" /></td>
        <td><input type="number" min="0" max="60" step="0.5" value="${escapeHtml(draft?.delay || "3")}" data-delay="${escapeHtml(p.id)}" /></td>
        <td class="jr-actions">
          <button type="button" class="ghost" data-connect="${escapeHtml(p.id)}">Connect</button>
          <button type="button" class="ghost" data-save="${escapeHtml(p.id)}">Save session</button>
          <button type="button" class="ghost danger-text" data-forget="${escapeHtml(p.id)}" ${connected ? "" : "disabled"}>Forget</button>
        </td>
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

  async function loadSessions() {
    const data = await bg("jobRightListSessions");
    const list = Array.isArray(data.sessions) ? data.sessions : [];
    state.sessions = {};
    for (const s of list) {
      if (s?.profileId) state.sessions[s.profileId] = s;
    }
  }

  async function loadProfiles() {
    showFlash();
    const [data] = await Promise.all([mindungApi("/api/profiles"), loadSessions()]);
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

  async function onConnect(profileId) {
    const p = profileById(profileId);
    await bg("jobRightConnect", { profileId, profileName: p?.name || "" });
    showFlash(
      "ok",
      `Opened jobright.ai for ${p?.name || "profile"}. Log in, then click Save session.`
    );
  }

  async function onSaveSession(profileId) {
    const p = profileById(profileId);
    const res = await bg("jobRightSaveSession", {
      profileId,
      profileName: p?.name || "",
    });
    if (res.session) state.sessions[profileId] = res.session;
    else await loadSessions();
    renderProfiles();
    showFlash("ok", `Saved JobRight session for ${p?.name || profileId}.`);
  }

  async function onForget(profileId) {
    const p = profileById(profileId);
    await bg("jobRightForgetSession", { profileId });
    delete state.sessions[profileId];
    if (state.drafts[profileId]) state.drafts[profileId].checked = false;
    renderProfiles();
    showFlash("ok", `Forgot JobRight session for ${p?.name || profileId}.`);
  }

  async function startRun() {
    try {
      showFlash();
      const jobs = [];
      root.querySelectorAll('input[type="checkbox"][data-id]').forEach((cb) => {
        if (!cb.checked || cb.disabled) return;
        const id = cb.getAttribute("data-id");
        const p = profileById(id);
        if (!sessionFor(id)) return;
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
        showFlash("err", "Select at least one profile with a saved JobRight session.");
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

  root.querySelector("#jr-tbody").addEventListener("click", (ev) => {
    const t = ev.target;
    if (!(t instanceof HTMLElement)) return;
    const connectId = t.getAttribute("data-connect");
    const saveId = t.getAttribute("data-save");
    const forgetId = t.getAttribute("data-forget");
    if (connectId) {
      onConnect(connectId).catch((e) => showFlash("err", e.message));
      return;
    }
    if (saveId) {
      onSaveSession(saveId).catch((e) => showFlash("err", e.message));
      return;
    }
    if (forgetId) {
      onForget(forgetId).catch((e) => showFlash("err", e.message));
    }
  });

  loadProfiles().catch((e) => {
    if (alive) showFlash("err", e.message);
  });

  return () => {
    alive = false;
    poll.dispose();
  };
}
