"use client";

import { useRef, useEffect } from "react";
import Editor from "@monaco-editor/react";

interface JsonEditorProps {
  value: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
  height?: string;
}

export function JsonEditor({ value, onChange, readOnly = false, height = "400px" }: JsonEditorProps) {
  return (
    <div className="rounded border border-zinc-200 overflow-hidden dark:border-zinc-700">
      <Editor
        height={height}
        defaultLanguage="json"
        value={value}
        onChange={(v) => onChange(v ?? "")}
        options={{
          readOnly,
          minimap: { enabled: false },
          fontSize: 13,
          lineNumbers: "on",
          scrollBeyondLastLine: false,
          wordWrap: "on",
          formatOnPaste: true,
          formatOnType: true,
        }}
        theme="vs-dark"
      />
    </div>
  );
}
