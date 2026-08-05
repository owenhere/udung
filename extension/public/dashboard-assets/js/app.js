import { mindungApi, bg, escapeHtml, showFlash, chatGptFramesTabOpen, getMindungBaseUrl } from "./api-client.js";
import { mount as mountJobRight } from "./views/jobright.js";
import { mount as mountResume } from "./views/resume.js";
import { mount as mountAutobid } from "./views/autobid.js";
import { mount as mountChatgpt } from "./views/chatgpt.js";
import { mount as mountSettings } from "./views/settings.js";

const routes = {
  jobright: mountJobRight,
  resume: mountResume,
  autobid: mountAutobid,
  chatgpt: mountChatgpt,
  settings: mountSettings,
};

let dispose = null;

function currentRoute() {
  const hash = (location.hash || "#/jobright").replace(/^#\/?/, "");
  const name = hash.split("/")[0] || "jobright";
  return routes[name] ? name : "jobright";
}

function setActiveNav(name) {
  document.querySelectorAll(".nav a").forEach((a) => {
    a.classList.toggle("active", a.getAttribute("data-route") === name);
  });
}

function render() {
  const name = currentRoute();
  setActiveNav(name);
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
    const framesOpen = await chatGptFramesTabOpen();
    if (framesOpen) {
      el.className = "health ok";
      el.textContent = "ChatGPT: frames open";
    } else {
      el.className = "health";
      el.textContent = "ChatGPT: open frames";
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

if (!location.hash) location.hash = "#/jobright";
loadHealth();
loadChatGptChip();
render();
setInterval(() => {
  loadHealth();
  loadChatGptChip();
}, 8000);

// silence unused import warnings in some bundlers
void escapeHtml;
void bg;
void showFlash;
