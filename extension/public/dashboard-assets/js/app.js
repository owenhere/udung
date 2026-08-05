import { mindungApi, bg, escapeHtml, showFlash, chatGptFramesReady, getMindungBaseUrl } from "./api-client.js";
import { mount as mountJobRight } from "./views/jobright.js";
import { mount as mountResume } from "./views/resume.js";
import { mount as mountAutobid } from "./views/autobid.js";
import { mount as mountSettings } from "./views/settings.js";

const routes = {
  jobright: mountJobRight,
  resume: mountResume,
  autobid: mountAutobid,
  settings: mountSettings,
  // Legacy hash — ChatGPT now lives on Resume
  chatgpt: () => {
    location.hash = "#/resume";
    return () => {};
  },
};

let dispose = null;

function currentRoute() {
  const hash = (location.hash || "#/jobright").replace(/^#\/?/, "");
  const name = hash.split("/")[0] || "jobright";
  return routes[name] ? name : "jobright";
}

function setActiveNav(name) {
  const navName = name === "chatgpt" ? "resume" : name;
  document.querySelectorAll(".nav a").forEach((a) => {
    a.classList.toggle("active", a.getAttribute("data-route") === navName);
  });
}

function syncChatGptHost(route) {
  document.body.dataset.route = route;
  const show = route === "resume";
  document.body.classList.toggle("route-resume", show);
  window.dispatchEvent(
    new CustomEvent("chatgpt-status", { detail: { framesOpen: true, visible: show } })
  );
}

function wireChatGptHost() {
  const resume = document.getElementById("frameResume");
  const bidqa = document.getElementById("frameBidqa");
  const resumePill = document.getElementById("cgResumePill");
  const bidqaPill = document.getElementById("cgBidqaPill");

  function mark(pill, label, ready) {
    if (!pill) return;
    pill.textContent = `${label} · ${ready ? "ready" : "loading"}`;
    pill.classList.toggle("on", !!ready);
    pill.classList.toggle("off", !ready);
  }

  let resumeReady = false;
  let bidReady = false;

  resume?.addEventListener("load", () => {
    resumeReady = true;
    mark(resumePill, "Session A", true);
  });
  bidqa?.addEventListener("load", () => {
    bidReady = true;
    mark(bidqaPill, "Session B", true);
  });

  function reloadFrame(which) {
    if (which === "resume" || which === "both") {
      resumeReady = false;
      mark(resumePill, "Session A", false);
      if (resume) {
        resume.name = "chatgpt-resume";
        resume.src = `https://chatgpt.com/?herex_slot=resume&_=${Date.now()}`;
      }
    }
    if (which === "bidqa" || which === "both") {
      bidReady = false;
      mark(bidqaPill, "Session B", false);
      if (bidqa) {
        bidqa.name = "chatgpt-bidqa";
        bidqa.src = `https://chatgpt.com/?herex_slot=bidqa&_=${Date.now()}`;
      }
    }
  }

  document.getElementById("btnReloadResumeFrame")?.addEventListener("click", () => reloadFrame("resume"));
  document.getElementById("btnReloadBidqaFrame")?.addEventListener("click", () => reloadFrame("bidqa"));
  document.getElementById("btnReloadBothFrames")?.addEventListener("click", () => reloadFrame("both"));

  // Auto-retry if a frame never loads
  setTimeout(() => {
    if (!resumeReady) reloadFrame("resume");
  }, 20000);
  setTimeout(() => {
    if (!bidReady) reloadFrame("bidqa");
  }, 20000);
}

function render() {
  const name = currentRoute();
  setActiveNav(name);
  syncChatGptHost(name);
  if (dispose) {
    dispose();
    dispose = null;
  }
  const app = document.getElementById("app");
  if (!app) return;
  app.innerHTML = "";
  const result = routes[name](app);
  dispose = typeof result === "function" ? result : null;
  if (result && typeof result.then === "function") {
    result.then((d) => {
      if (currentRoute() === name) dispose = d || null;
    });
  }
}

async function loadHealth() {
  const el = document.getElementById("health");
  try {
    const base = await getMindungBaseUrl();
    await mindungApi("/api/profiles");
    el.className = "health ok";
    el.textContent = `herex OK · ${base}`;
  } catch (e) {
    el.className = "health bad";
    el.textContent = e.message || "herex unreachable — log in at the app URL";
  }
}

async function loadChatGptChip() {
  const el = document.getElementById("chatgptHealth");
  try {
    const ready = await chatGptFramesReady();
    if (ready) {
      el.className = "health ok";
      el.textContent = "ChatGPT: frames in dashboard";
    } else {
      el.className = "health";
      el.textContent = "ChatGPT: open dashboard";
    }
  } catch (e) {
    el.className = "health bad";
    el.textContent = "ChatGPT: " + (e.message || "error");
  }
}

window.addEventListener("hashchange", render);
window.addEventListener("chatgpt-status", () => {
  loadChatGptChip();
});

wireChatGptHost();
if (!location.hash) location.hash = "#/jobright";
loadHealth();
loadChatGptChip();
render();
setInterval(() => {
  loadHealth();
  loadChatGptChip();
}, 8000);

void escapeHtml;
void bg;
void showFlash;
