import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import puppeteer, { type Browser, type BrowserContext } from "puppeteer";
import { withChromeExecutable } from "./chrome.js";
import { assertConfig, config } from "./config.js";
import {
  clearHerexSessionCookie,
  fetchProfiles,
  setHerexSessionCookie,
} from "./herex-api.js";
import { deleteSession, listSessionMeta, normalizeProfileId } from "./sessions.js";
import {
  cancelJobRightConnect,
  finishJobRightConnect,
  isConnectActive,
  startJobRightConnect,
} from "./connect.js";
import { runProfileWorker, type WorkerProgress } from "./worker.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

assertConfig();

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  next();
});
app.use(express.static(path.join(__dirname, "..", "public")));

type RunState = {
  runId: string;
  running: boolean;
  startedAt: string;
  workers: Record<string, WorkerProgress>;
  stopRequested: boolean;
};

let currentRun: RunState | null = null;
let sharedBrowser: Browser | null = null;
const activeContexts = new Set<BrowserContext>();
let forceFinalizeTimer: ReturnType<typeof setTimeout> | null = null;

function registerWorkerContext(ctx: BrowserContext): () => void {
  activeContexts.add(ctx);
  return () => {
    activeContexts.delete(ctx);
  };
}

function finalizeRunWorkers(status = "Stopped") {
  if (!currentRun) return;
  currentRun.running = false;
  for (const w of Object.values(currentRun.workers)) {
    if (w.running) {
      w.running = false;
      w.finished = true;
      if (w.phase !== "complete" && w.phase !== "error") {
        w.phase = "complete";
        w.status = w.status || status;
      }
    }
  }
}

async function abortActiveRun(reason = "Stopped") {
  if (currentRun) currentRun.stopRequested = true;
  const contexts = [...activeContexts];
  await Promise.all(contexts.map((ctx) => ctx.close().catch(() => {})));
  activeContexts.clear();

  if (forceFinalizeTimer) clearTimeout(forceFinalizeTimer);
  forceFinalizeTimer = setTimeout(() => {
    forceFinalizeTimer = null;
    if (currentRun?.stopRequested && currentRun.running) {
      finalizeRunWorkers(reason);
    }
  }, 8000);
}

async function getSharedBrowser(): Promise<Browser> {
  if (sharedBrowser && sharedBrowser.connected) return sharedBrowser;
  sharedBrowser = await puppeteer.launch(
    withChromeExecutable({
      headless: config.workerHeadless,
      defaultViewport: { width: 1280, height: 900 },
      args: ["--disable-blink-features=AutomationControlled"],
    })
  );
  sharedBrowser.on("disconnected", () => {
    sharedBrowser = null;
  });
  return sharedBrowser;
}

app.get("/api/health", async (_req, res) => {
  let herexAuthOk = false;
  let herexAuthError = "";
  try {
    await fetchProfiles();
    herexAuthOk = true;
  } catch (err) {
    herexAuthError = err instanceof Error ? err.message : "HereX auth failed";
  }
  res.json({
    ok: true,
    herexBaseUrl: config.herexBaseUrl,
    userEmail: config.herexUserEmail,
    hasSecret: Boolean(config.runnerSecret),
    herexAuthOk,
    herexAuthError: herexAuthOk ? undefined : herexAuthError,
    // Legacy aliases
    mindungBaseUrl: config.herexBaseUrl,
    mindungAuthOk: herexAuthOk,
    mindungAuthError: herexAuthOk ? undefined : herexAuthError,
  });
});

/** Session meta only — used by extension dashboard (profiles come from HereX cookies). */
app.get("/api/sessions", async (_req, res) => {
  try {
    const sessions = await listSessionMeta();
    res.json({
      sessions: sessions.map((s) => ({
        ...s,
        connectInProgress: isConnectActive(s.profileId),
      })),
      connecting: [], // connect-in-progress without saved session handled client-side via connect APIs
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "Failed to list sessions",
    });
  }
});

app.get("/api/profiles", async (_req, res) => {
  try {
    const profiles = await fetchProfiles();
    const sessions = await listSessionMeta();
    const sessionMap = new Map(sessions.map((s) => [normalizeProfileId(s.profileId), s]));
    res.json({
      profiles: profiles.map((p) => {
        const id = normalizeProfileId(String(p._id));
        const session = sessionMap.get(id);
        return {
          id,
          name: p.profile?.info?.name || id,
          email: p.profile?.info?.email || "",
          roles: Array.isArray(p.roles) ? p.roles : [],
          useForJobSave: p.useForJobSave !== false,
          jobRightConnected: Boolean(session),
          sessionSavedAt: session?.savedAt || null,
          connectInProgress: isConnectActive(id),
        };
      }),
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "Failed to load profiles",
    });
  }
});

app.post("/api/connect/start", async (req, res) => {
  const profileId = String(req.body?.profileId || "").trim();
  const profileName = String(req.body?.profileName || profileId).trim();
  if (!profileId) {
    res.status(400).json({ error: "profileId required" });
    return;
  }
  const result = await startJobRightConnect({ profileId, profileName });
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(result);
});

app.post("/api/connect/save", async (req, res) => {
  const profileId = String(req.body?.profileId || "").trim();
  const profileName = String(req.body?.profileName || profileId).trim();
  if (!profileId) {
    res.status(400).json({ error: "profileId required" });
    return;
  }
  const result = await finishJobRightConnect({ profileId, profileName });
  if (!result.ok) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.json(result);
});

app.post("/api/connect/cancel", async (req, res) => {
  const profileId = String(req.body?.profileId || "").trim();
  if (!profileId) {
    res.status(400).json({ error: "profileId required" });
    return;
  }
  await cancelJobRightConnect(profileId);
  res.json({ ok: true });
});

app.delete("/api/sessions/:profileId", async (req, res) => {
  const ok = await deleteSession(req.params.profileId);
  res.json({ ok });
});

app.get("/api/run/status", (_req, res) => {
  res.json({ run: currentRun });
});

app.post("/api/run/stop", (_req, res) => {
  void abortActiveRun("Stopped");
  res.json({ ok: true });
});

/** Force-clear a stuck run when workers hung but UI still shows running. */
app.post("/api/run/reset", (_req, res) => {
  void abortActiveRun("Stopped");
  finalizeRunWorkers("Stopped");
  res.json({ ok: true, run: currentRun });
});

app.post("/api/run/start", async (req, res) => {
  if (currentRun?.running) {
    res.status(409).json({ error: "A run is already in progress." });
    return;
  }

  const jobs = Array.isArray(req.body?.jobs) ? req.body.jobs : [];
  const herexCookie =
    typeof req.body?.herexCookie === "string"
      ? req.body.herexCookie.trim()
      : typeof req.body?.mindungCookie === "string"
        ? req.body.mindungCookie.trim()
        : "";
  const duplicateNever = req.body?.duplicateNever !== false;
  const duplicateGraceMonthsRaw = Number(req.body?.duplicateGraceMonths);
  const duplicateGraceMonths =
    Number.isFinite(duplicateGraceMonthsRaw) && duplicateGraceMonthsRaw >= 1
      ? Math.min(120, Math.trunc(duplicateGraceMonthsRaw))
      : 1;
  type JobSpec = { profileId: string; profileName?: string; targetSaves?: number; delaySeconds?: number };
  const specs: JobSpec[] = jobs
    .map((j: JobSpec) => ({
      profileId: String(j?.profileId || "").trim(),
      profileName: String(j?.profileName || "").trim(),
      targetSaves: Math.max(1, Math.min(100, Number(j?.targetSaves) || 10)),
      delaySeconds: Math.max(0, Math.min(60, Number(j?.delaySeconds) || 3)),
    }))
    .filter((j: JobSpec & { profileId: string }) => j.profileId);

  if (specs.length === 0) {
    res.status(400).json({ error: "Select at least one profile with a target count." });
    return;
  }

  // Prefer the extension's logged-in HereX session for /api/extension/store.
  if (herexCookie) {
    setHerexSessionCookie(herexCookie);
  } else {
    clearHerexSessionCookie();
  }

  const runId = `run_${Date.now()}`;
  currentRun = {
    runId,
    running: true,
    startedAt: new Date().toISOString(),
    workers: {},
    stopRequested: false,
  };

  for (const spec of specs) {
    currentRun.workers[spec.profileId] = {
      profileId: spec.profileId,
      profileName: spec.profileName || spec.profileId,
      status: "Queued…",
      phase: "queued",
      target: spec.targetSaves || 10,
      saved: 0,
      processed: 0,
      skippedDuplicates: 0,
      skippedNoMatch: 0,
      skippedLinkedIn: 0,
      skippedPersonio: 0,
      running: true,
    };
  }

  res.json({ ok: true, runId, workerCount: specs.length });

  // Fire parallel workers (do not await before response).
  void (async () => {
    try {
      const browser = await getSharedBrowser();
      await Promise.all(
        specs.map((spec) =>
          runProfileWorker(browser, {
            profileId: spec.profileId,
            profileName: spec.profileName || spec.profileId,
            targetSaves: spec.targetSaves || 10,
            delayBetweenJobsMs: Math.round((spec.delaySeconds || 3) * 1000),
            duplicateNever,
            duplicateGraceMonths,
            shouldStop: () => Boolean(currentRun?.stopRequested),
            registerContext: registerWorkerContext,
            onProgress: (p) => {
              if (currentRun) currentRun.workers[p.profileId] = p;
            },
          })
        )
      );
    } catch (err) {
      console.error("Run failed:", err);
    } finally {
      clearHerexSessionCookie();
      if (forceFinalizeTimer) {
        clearTimeout(forceFinalizeTimer);
        forceFinalizeTimer = null;
      }
      activeContexts.clear();
      if (currentRun) {
        const stopped = currentRun.stopRequested;
        currentRun.running = false;
        for (const w of Object.values(currentRun.workers)) {
          if (w.running) {
            w.running = false;
            w.finished = true;
            if (w.phase !== "complete" && w.phase !== "error") {
              w.phase = "complete";
              w.status =
                w.status ||
                (stopped ? `Stopped at ${w.saved}/${w.target}` : "Stopped");
            }
          }
        }
      }
    }
  })();
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "..", "public", "index.html"));
});

app.listen(config.port, () => {
  console.log(`JobRight multi-profile runner: http://localhost:${config.port}`);
  console.log(`HereX API: ${config.herexBaseUrl} as ${config.herexUserEmail}`);
});
