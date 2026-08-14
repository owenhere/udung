import { useCallback, useEffect, useRef, useState } from "react";

type FrameKey = "resume" | "bidqa";

const FRAME_SRC: Record<FrameKey, string> = {
  resume: "https://chatgpt.com/?herex_slot=resume",
  bidqa: "https://chatgpt.com/?herex_slot=bidqa",
};

export function ChatGptFramesApp() {
  const [resumeKey, setResumeKey] = useState(0);
  const [bidKey, setBidKey] = useState(0);
  const [resumeReady, setResumeReady] = useState(false);
  const [bidReady, setBidReady] = useState(false);
  const [status, setStatus] = useState("Load chatgpt.com in both frames, then log in.");
  const resumeRef = useRef<HTMLIFrameElement>(null);
  const bidRef = useRef<HTMLIFrameElement>(null);

  const reload = useCallback((which: FrameKey | "both") => {
    if (which === "resume" || which === "both") {
      setResumeReady(false);
      setResumeKey((k) => k + 1);
    }
    if (which === "bidqa" || which === "both") {
      setBidReady(false);
      setBidKey((k) => k + 1);
    }
    setStatus("Reloading frame(s)…");
  }, []);

  useEffect(() => {
    const n = (resumeReady ? 1 : 0) + (bidReady ? 1 : 0);
    if (n === 2) setStatus("Ready · 2 frames — keep this page open in the background.");
  }, [resumeReady, bidReady]);

  // If Session A never fires onLoad, force a reload (prevents worker falling onto Session B).
  useEffect(() => {
    if (resumeReady) return;
    const t = window.setTimeout(() => {
      setStatus("Session A still loading — reloading resume frame…");
      setResumeKey((k) => k + 1);
    }, 20000);
    return () => window.clearTimeout(t);
  }, [resumeReady, resumeKey]);

  useEffect(() => {
    if (bidReady) return;
    const t = window.setTimeout(() => {
      setStatus("Session B still loading — reloading bidqa frame…");
      setBidKey((k) => k + 1);
    }, 20000);
    return () => window.clearTimeout(t);
  }, [bidReady, bidKey]);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.data?.type !== "HEREX_FOCUS_CHATGPT_FRAME") return;
      const frame = e.data.slot === "bidqa" ? bidRef.current : resumeRef.current;
      try {
        window.focus();
        frame?.focus();
      } catch {
        // ignore
      }
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, []);

  return (
    <div className="layout">
      <div className="main">
        <header className="header">
          <h1>HereX — ChatGPT</h1>
          <p>Each Listen / worker uses a frame. Keep this page open in the background.</p>
        </header>
        <div className="frames">
          <section className="frame">
            <div className="frame-bar">
              <span>
                Auto script · frame-resume {resumeReady ? "(ready)" : "(loading)"}
              </span>
              <span className={`pill ${resumeReady ? "ready" : ""}`}>
                {resumeReady ? "ready" : "loading"}
              </span>
            </div>
            <iframe
              ref={resumeRef}
              key={resumeKey}
              name="chatgpt-resume"
              title="ChatGPT Resume"
              src={FRAME_SRC.resume}
              allow="clipboard-read; clipboard-write"
              onLoad={() => setResumeReady(true)}
            />
          </section>
          <section className="frame">
            <div className="frame-bar">
              <span>
                qa0 · frame-bidqa {bidReady ? "(ready)" : "(loading)"}
              </span>
              <span className={`pill ${bidReady ? "ready" : ""}`}>
                {bidReady ? "ready" : "loading"}
              </span>
            </div>
            <iframe
              ref={bidRef}
              key={bidKey}
              name="chatgpt-bidqa"
              title="ChatGPT Bid QA"
              src={FRAME_SRC.bidqa}
              allow="clipboard-read; clipboard-write"
              onLoad={() => setBidReady(true)}
            />
          </section>
        </div>
      </div>

      <aside className="side">
        <div>
          <h2>Auto script</h2>
          <p>Session A · side panel Auto Generate / Update</p>
          <p className="status" style={{ marginTop: 8 }}>
            {resumeReady ? "ready" : "loading…"}
          </p>
          <div className="row" style={{ marginTop: 10 }}>
            <button type="button" onClick={() => reload("resume")}>
              Reload A
            </button>
          </div>
        </div>
        <div>
          <h2>Listen path</h2>
          <p>Session B · QA worker (qa0)</p>
          <p className="status" style={{ marginTop: 8 }}>
            {bidReady ? "qa0 ready" : "loading…"}
          </p>
          <div className="row" style={{ marginTop: 10 }}>
            <button type="button" onClick={() => reload("bidqa")}>
              Reload B
            </button>
          </div>
        </div>
        <div>
          <h2>Running frames</h2>
          <p className="status">{status}</p>
          <div className="row" style={{ marginTop: 10 }}>
            <button type="button" className="primary" onClick={() => reload("both")}>
              Reload both
            </button>
          </div>
        </div>
        <div>
          <h2>How to use</h2>
          <ul>
            <li>Log in once in either frame (shared cookies).</li>
            <li>Keep this tab open while workers run.</li>
            <li>Side panel → Open ChatGPT frames opens this page.</li>
          </ul>
        </div>
      </aside>
    </div>
  );
}
