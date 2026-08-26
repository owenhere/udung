import { escapeHtml } from "../api-client.js";

export function jobRightProgressHtml(run) {
  if (!run) return "";
  const workers = Object.values(run.workers || {});
  return workers
    .map((w) => {
      const pct = w.target ? Math.min(100, (w.saved / w.target) * 100) : 0;
      return `
        <div class="card">
          <h3>${escapeHtml(w.profileName || w.profileId)}</h3>
          <div class="meta">
            Saved ${w.saved}/${w.target} · Processed ${w.processed} ·
            Dup ${w.skippedDuplicates} · No-match ${w.skippedNoMatch} · LI ${w.skippedLinkedIn} · Personio ${w.skippedPersonio || 0}
          </div>
          <div class="meta">${escapeHtml(w.status || "")}</div>
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
        </div>
      `;
    })
    .join("");
}

export function simpleProgressCard(title, lines) {
  return `
    <div class="card">
      <h3>${escapeHtml(title)}</h3>
      ${lines.map((l) => `<div class="meta">${escapeHtml(l)}</div>`).join("")}
    </div>
  `;
}
