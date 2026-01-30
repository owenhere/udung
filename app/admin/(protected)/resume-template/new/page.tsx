"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { CodeEditor } from "@/components/CodeEditor";
import { ResumePreview } from "@/components/ResumePreview";
import { DUMMY_RESUME } from "@/lib/dummyResume";
import type { ResumeTemplateData } from "@/types";

const DEFAULT_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>{{info.name}} - Resume</title>
  <style>
    body { font-family: Arial, sans-serif; color: #222; line-height: 1.6; padding: 40px; }
    .resume { max-width: 900px; margin: auto; background: #fff; padding: 40px; }
    h1 { font-size: 32px; margin-bottom: 4px; }
    h2 { font-size: 18px; color: #555; margin-bottom: 12px; }
    .contact { font-size: 14px; color: #444; margin-bottom: 24px; }
    section { margin-top: 32px; }
    .section-title { font-size: 16px; font-weight: bold; border-bottom: 1px solid #ddd; padding-bottom: 4px; margin-bottom: 12px; text-transform: uppercase; }
    .summary, .experience-description, .education-summary, .certification-summary { white-space: pre-line; font-size: 14px; }
    .skill-category { font-weight: bold; }
    ul { margin: 6px 0 0 18px; }
    .meta { font-size: 13px; color: #666; }
  </style>
</head>
<body>
  <main class="resume">
    <header>
      <h1>{{info.name}}</h1>
      <h2>{{info.title}}</h2>
      <div class="contact">{{info.location}} | {{info.email}} | {{info.phone}} | {{info.linkedin}}</div>
    </header>
    {{#if summary}}
    <section>
      <div class="section-title">Summary</div>
      <p class="summary">{{summary}}</p>
    </section>
    {{/if}}
    {{#if skills}}
    <section>
      <div class="section-title">Skills</div>
      {{#each skills}}
      <div class="skill-item">
        <span class="skill-category">{{category}}</span>
        <ul>{{#each skills}}<li>{{this}}</li>{{/each}}</ul>
      </div>
      {{/each}}
    </section>
    {{/if}}
    {{#if experience}}
    <section>
      <div class="section-title">Experience</div>
      {{#each experience}}
      <div class="experience-item">
        <h3>{{title}} — {{company}}</h3>
        <div class="meta">{{location}} | {{startDate}} – {{endDate}}</div>
        <p class="experience-description">{{description}}</p>
      </div>
      {{/each}}
    </section>
    {{/if}}
    {{#if education}}
    <section>
      <div class="section-title">Education</div>
      {{#each education}}
      <div class="education-item">
        <h3>{{degree}}</h3>
        <div class="meta">{{school}} | {{startDate}} – {{endDate}}</div>
        <p class="education-summary">{{summary}}</p>
      </div>
      {{/each}}
    </section>
    {{/if}}
    {{#if certifications}}
    <section>
      <div class="section-title">Certifications</div>
      {{#each certifications}}
      <div class="certification-item">
        <h3>{{name}}</h3>
        <div class="meta">{{issuer}} | {{date}}</div>
        <p class="certification-summary">{{summary}}</p>
      </div>
      {{/each}}
    </section>
    {{/if}}
  </main>
</body>
</html>
`;

export default function NewResumeTemplatePage() {
  const router = useRouter();
  const [name, setName] = useState("New Template");
  const [templateContent, setTemplateContent] = useState(DEFAULT_HTML);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const handleSave = async () => {
    setError("");
    setSaving(true);
    try {
      const res = await fetch("/api/templates/new", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, template: templateContent }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Create failed");
        setSaving(false);
        return;
      }
      router.push("/admin/resume-template-management");
      router.refresh();
    } catch {
      setError("Create failed");
      setSaving(false);
    }
  };

  const previewData: ResumeTemplateData = DUMMY_RESUME;

  return (
    <div className="mx-auto w-full max-w-full px-4 py-8">
      <div className="mb-4 flex items-center gap-2">
        <Link
          href="/admin/resume-template-management"
          className="text-sm text-zinc-600 hover:underline dark:text-zinc-400"
        >
          ← Resume Template Management
        </Link>
      </div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div>
            <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
              Name
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="rounded border border-zinc-300 px-3 py-2 text-zinc-900 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-100"
            />
          </div>
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="rounded bg-zinc-900 px-4 py-1.5 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          {saving ? "Creating..." : "Save"}
        </button>
      </div>
      {error && <p className="mb-2 text-sm text-red-600 dark:text-red-400">{error}</p>}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div>
          <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
            HTML template
          </label>
          <CodeEditor
            value={templateContent}
            onChange={setTemplateContent}
            language="html"
            readOnly={false}
            height="70vh"
          />
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
            Preview (dummy data)
          </label>
          <div className="h-[70vh] min-h-[400px] overflow-auto rounded border border-zinc-200 bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800">
            <ResumePreview
              template={templateContent}
              resume={previewData}
              iframeId="admin-template-new-preview"
              className="min-h-[70vh] w-full"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
