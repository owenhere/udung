import { mindungApi, bg, escapeHtml, showFlash } from "../api-client.js";
import { createStatusPoll } from "../components/status-poll.js";
import { jobRightProgressHtml } from "../components/progress-card.js";

export function mount(root) {
  let alive = true;
  const state = {
    profiles: [],
    /** @type {Record<string, { profileId: string, profileName?: string, savedAt?: string, cookieCount?: number, connectInProgress?: boolean }>} */
    sessions: {},
    drafts: {},
    run: null,
    runnerOk: null,
    runnerAuthOk: null,
  };

  root.innerHTML = `
    <h1>JobRight save</h1>
    <p class="sub">
      Each Mindung profile uses its <strong>own JobRight account</strong> in a
      <strong>separate Chrome window</strong> (Puppeteer runner).
      Connect → log in → Save session, then Start selected runs
      <strong>in parallel</strong> (one browser context per account).
    </p>
    <div class="bar">
      <button type="button" class="primary" id="jr-refresh">Refresh</button>
      <button type="button" class="primary" id="jr-start">Start selected (parallel)</button>
      <button type="button" class="danger" id="jr-stop" disabled>Stop</button>
      <span class="meta" id="jr-runner-health">Runner: …</span>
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
      Requires <code>jobright-runner</code> on <code>http://localhost:3847</code>
      (<code>cd jobright-runner && npm start</code>).
      Profiles load from Mindung (you must be logged in at localhost:3000).
      Connect opens a new Chrome — not your extension browser tab.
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

  function renderHealth() {
    const el = root.querySelector("#jr-runner-health");
    if (!el) return;
    if (state.runnerOk === true) {
      el.textContent = state.runnerAuthOk
        ? "Runner: online · Mindung auth OK"
        : "Runner: online · Mindung auth FAIL (check jobright-runner/.env email+secret)";
    } else if (state.runnerOk === false) {
      el.textContent = "Runner: offline — npm start in jobright-runner";
    } else {
      el.textContent = "Runner: …";
    }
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
      const connected = Boolean(sess && (sess.cookieCount == null || sess.cookieCount > 0));
      const defaultChecked = draft ? draft.checked : p.useForJobSave !== false && connected;
      const checked = connected && defaultChecked;
      const savedLabel = connected
        ? `Connected${sess.savedAt ? ` · ${new Date(sess.savedAt).toLocaleString()}` : ""}`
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
          <button type="button" class="ghost" data-cancel="${escapeHtml(p.id)}">Cancel</button>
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
    try {
      const data = await bg("jobRightListSessions");
      const list = Array.isArray(data.sessions) ? data.sessions : [];
      state.sessions = {};
      for (const s of list) {
        if (s?.profileId) state.sessions[s.profileId] = s;
      }
    } catch {
      state.sessions = {};
    }
  }

  async function loadProfiles() {
    showFlash();
    const health = await bg("jobRightRunnerHealth").catch((e) => ({
      ok: false,
      error: e.message,
      mindungAuthOk: false,
    }));
    state.runnerOk = health.ok === true;
    state.runnerAuthOk = health.mindungAuthOk === true;
    renderHealth();

    // Profiles from Mindung (browser NextAuth cookie) — not via runner secret.
    const data = await mindungApi("/api/profiles");
    if (!alive) return;
    const list = Array.isArray(data) ? data : data.profiles || [];
    await loadSessions();
    if (!alive) return;

    state.profiles = list.map((p) => ({
      id: String(p._id || p.id),
      name: p.profile?.info?.name || p.name || p._id,
      email: p.profile?.info?.email || p.email || "",
      roles: p.roles || [],
      useForJobSave: p.useForJobSave,
    }));
    renderProfiles();

    if (!health.ok) {
      showFlash("err", health.error || "JobRight runner offline (Connect/Start need it)");
    } else if (!health.mindungAuthOk) {
      showFlash(
        "err",
        health.mindungAuthError ||
          "Runner cannot auth to Mindung — set MINDUNG_USER_EMAIL to your admin login in jobright-runner/.env (same JOBRIGHT_RUNNER_SECRET as Next.js)"
      );
    }
  }

  function profileById(id) {
    return state.profiles.find((p) => p.id === id);
  }

  async function onConnect(profileId) {
    const p = profileById(profileId);
    await bg("jobRightConnect", { profileId, profileName: p?.name || "" });
    showFlash(
      "ok",
      `Opened a new Chrome for ${p?.name || "profile"}. Sign in on JobRight, then Save session.`
    );
    await loadSessions();
    renderProfiles();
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

  async function onCancel(profileId) {
    await bg("jobRightCancelConnect", { profileId });
    showFlash("ok", "Connect cancelled.");
    await loadSessions();
    renderProfiles();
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
      showFlash("ok", `Started ${jobs.length} parallel JobRight worker(s).`);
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
    const cancelId = t.getAttribute("data-cancel");
    const forgetId = t.getAttribute("data-forget");
    if (connectId) {
      onConnect(connectId).catch((e) => showFlash("err", e.message));
      return;
    }
    if (saveId) {
      onSaveSession(saveId).catch((e) => showFlash("err", e.message));
      return;
    }
    if (cancelId) {
      onCancel(cancelId).catch((e) => showFlash("err", e.message));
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
