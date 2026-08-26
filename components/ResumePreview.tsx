"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Handlebars from "handlebars";
import type { ResumeTemplateData } from "@/types";
import { buildResumeTemplateData } from "@/lib/handlebars";

interface ResumePreviewProps {
  template: string;
  resume: ResumeTemplateData;
  iframeId?: string;
  className?: string;
}

export function ResumePreview({
  template,
  resume,
  iframeId = "resume-preview-iframe",
  className,
}: ResumePreviewProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [iframeHeight, setIframeHeight] = useState(800);
  const data = useMemo(() => buildResumeTemplateData(resume), [resume]);
  const html = useMemo(() => {
    try {
      const compiled = Handlebars.compile(template);
      let out = compiled(data);
      // Keep template body padding; only kill default browser margin / tinted bg.
      const previewStyle =
        "<style>html{background:#fff!important;}body{margin:0!important;background:#fff!important;box-sizing:border-box;}</style>";
      if (out.includes("</head>")) {
        out = out.replace("</head>", `${previewStyle}</head>`);
      } else {
        out = previewStyle + out;
      }
      return out;
    } catch {
      return "<p>Invalid template or data.</p>";
    }
  }, [template, data]);

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    const measure = () => {
      try {
        const doc = iframe.contentDocument;
        const body = doc?.body;
        const root = doc?.documentElement;
        if (!body || !root) return;
        const next = Math.max(body.scrollHeight, root.scrollHeight, 400);
        setIframeHeight(next);
      } catch {
        /* ignore */
      }
    };

    const onLoad = () => {
      measure();
      // Re-measure after fonts/images settle.
      window.setTimeout(measure, 50);
      window.setTimeout(measure, 250);
    };

    iframe.addEventListener("load", onLoad);
    if (iframe.contentDocument?.readyState === "complete") onLoad();
    return () => iframe.removeEventListener("load", onLoad);
  }, [html]);

  return (
    <iframe
      ref={iframeRef}
      id={iframeId}
      title="Resume preview"
      className={`resume-preview w-full border-0 ${className ?? ""}`}
      style={{ height: iframeHeight, minHeight: 400 }}
      srcDoc={html}
      sandbox="allow-same-origin"
    />
  );
}
