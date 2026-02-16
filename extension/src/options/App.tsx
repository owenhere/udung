import { useEffect, useMemo, useState } from "react";

export default function App() {
  const [negativeKeywordsText, setNegativeKeywordsText] = useState("");
  const [positiveKeywordsText, setPositiveKeywordsText] = useState("");
  const [status, setStatus] = useState("Loading...");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    chrome.storage.local.get(["highlightNegativeKeywords", "highlightPositiveKeywords"], (data) => {
      const negativeValue =
        typeof data.highlightNegativeKeywords === "string" ? data.highlightNegativeKeywords : "";
      const positiveValue =
        typeof data.highlightPositiveKeywords === "string" ? data.highlightPositiveKeywords : "";
      setNegativeKeywordsText(negativeValue);
      setPositiveKeywordsText(positiveValue);
      setStatus("Ready");
    });
  }, []);

  const negativeCount = useMemo(() => {
    return negativeKeywordsText
      .split(/[\n,]/g)
      .map((item) => item.trim())
      .filter(Boolean).length;
  }, [negativeKeywordsText]);

  const positiveCount = useMemo(() => {
    return positiveKeywordsText
      .split(/[\n,]/g)
      .map((item) => item.trim())
      .filter(Boolean).length;
  }, [positiveKeywordsText]);

  const saveKeywords = async () => {
    setSaving(true);
    setStatus("Saving...");
    try {
      await chrome.storage.local.set({
        highlightNegativeKeywords: negativeKeywordsText,
        highlightPositiveKeywords: positiveKeywordsText,
      });
      setStatus("Saved");
    } catch {
      setStatus("Save failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ maxWidth: "680px", margin: "12px auto" }}>
      <h2 style={{ margin: "0 0 8px", fontSize: "18px" }}>Keyword Options</h2>
      <p style={{ margin: "0 0 10px", fontSize: "12px", color: "#52525b" }}>
        Define keywords for the side panel highlight action.
      </p>
      <label>Negative keywords (comma or new line)</label>
      <textarea
        value={negativeKeywordsText}
        onChange={(e) => setNegativeKeywordsText(e.target.value)}
        placeholder={"no sponsorship\non-site only, unpaid"}
        rows={8}
      />
      <p style={{ margin: "6px 0 10px", fontSize: "12px", color: "#52525b" }}>Negative count: {negativeCount}</p>
      <label>Positive keywords (comma or new line)</label>
      <textarea
        value={positiveKeywordsText}
        onChange={(e) => setPositiveKeywordsText(e.target.value)}
        placeholder={"remote\nvisa support, full-time"}
        rows={8}
      />
      <p style={{ margin: "6px 0", fontSize: "12px", color: "#52525b" }}>Positive count: {positiveCount}</p>
      <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
        <button type="button" className="btn-primary" onClick={saveKeywords} disabled={saving}>
          {saving ? "Saving..." : "Save keywords"}
        </button>
        <span style={{ fontSize: "12px", color: "#52525b" }}>Status: {status}</span>
      </div>
    </div>
  );
}
