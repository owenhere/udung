"use client";

import { useEffect, useRef, useState } from "react";
import {
  extractPastedHtml,
  notesHtmlFromPlain,
  sanitizeNotesHtml,
} from "@/lib/rich-notes";

type Props = {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  minHeight?: string;
};

export function RichNotesEditor({
  value,
  onChange,
  placeholder = "Paste from Word, Outlook, or Teams… font styles are kept.",
  minHeight = "12rem",
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const rangeRef = useRef<Range | null>(null);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || focused) return;
    const next = value || "";
    if (el.innerHTML !== next) el.innerHTML = next;
  }, [value, focused]);

  const saveRange = () => {
    const el = ref.current;
    const sel = window.getSelection();
    if (!el || !sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!el.contains(range.commonAncestorContainer)) return;
    rangeRef.current = range;
  };

  const restoreRange = () => {
    const el = ref.current;
    el?.focus();
    const range = rangeRef.current;
    if (!range) return;
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  };

  const insertHtmlAtCaret = (html: string) => {
    const editor = ref.current;
    if (!editor) return;
    editor.focus();
    const sel = window.getSelection();
    if (!sel) return;
    if (sel.rangeCount === 0 || !editor.contains(sel.anchorNode)) {
      const fallback = document.createRange();
      fallback.selectNodeContents(editor);
      fallback.collapse(false);
      sel.removeAllRanges();
      sel.addRange(fallback);
    }
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const temp = document.createElement("div");
    temp.innerHTML = html;
    const frag = document.createDocumentFragment();
    let last: ChildNode | null = null;
    while (temp.firstChild) last = frag.appendChild(temp.firstChild);
    const marker = document.createElement("span");
    marker.setAttribute("data-notes-caret", "1");
    frag.appendChild(marker);
    range.insertNode(frag);
    const caretAt = editor.querySelector("[data-notes-caret]");
    if (caretAt) {
      const after = document.createRange();
      after.setStartBefore(caretAt);
      after.collapse(true);
      caretAt.remove();
      sel.removeAllRanges();
      sel.addRange(after);
      rangeRef.current = after;
    } else if (last) {
      const after = document.createRange();
      after.setStartAfter(last);
      after.collapse(true);
      sel.removeAllRanges();
      sel.addRange(after);
      rangeRef.current = after;
    }
  };

  const emit = () => {
    const el = ref.current;
    if (!el) return;
    onChange(sanitizeNotesHtml(el.innerHTML));
  };

  const run = (cmd: string, arg?: string) => {
    restoreRange();
    document.execCommand("styleWithCSS", false, "false");
    document.execCommand(cmd, false, arg);
    saveRange();
    emit();
  };

  return (
    <div className="overflow-hidden rounded-md border border-zinc-300 dark:border-zinc-600">
      <div className="flex flex-wrap gap-1 border-b border-zinc-200 bg-zinc-50 px-2 py-1 dark:border-zinc-700 dark:bg-zinc-900">
        <button
          type="button"
          className="rounded px-2 py-0.5 text-sm font-bold hover:bg-zinc-200 dark:hover:bg-zinc-800"
          onMouseDown={(e) => {
            e.preventDefault();
            saveRange();
          }}
          onClick={() => run("bold")}
        >
          B
        </button>
        <button
          type="button"
          className="rounded px-2 py-0.5 text-sm italic hover:bg-zinc-200 dark:hover:bg-zinc-800"
          onMouseDown={(e) => {
            e.preventDefault();
            saveRange();
          }}
          onClick={() => run("italic")}
        >
          I
        </button>
        <button
          type="button"
          className="rounded px-2 py-0.5 text-sm underline hover:bg-zinc-200 dark:hover:bg-zinc-800"
          onMouseDown={(e) => {
            e.preventDefault();
            saveRange();
          }}
          onClick={() => run("underline")}
        >
          U
        </button>
        <select
          className="rounded border border-zinc-300 bg-white px-1 py-0.5 text-xs dark:border-zinc-600 dark:bg-zinc-800"
          defaultValue=""
          onMouseDown={saveRange}
          onChange={(e) => {
            if (e.target.value) run("fontName", e.target.value);
            e.target.value = "";
          }}
        >
          <option value="" disabled>
            Font
          </option>
          <option value="Calibri">Calibri</option>
          <option value="Arial">Arial</option>
          <option value="Times New Roman">Times New Roman</option>
          <option value="Georgia">Georgia</option>
          <option value="Courier New">Courier New</option>
        </select>
        <select
          className="rounded border border-zinc-300 bg-white px-1 py-0.5 text-xs dark:border-zinc-600 dark:bg-zinc-800"
          defaultValue=""
          onMouseDown={saveRange}
          onChange={(e) => {
            if (e.target.value) run("fontSize", e.target.value);
            e.target.value = "";
          }}
        >
          <option value="" disabled>
            Size
          </option>
          <option value="2">Small</option>
          <option value="3">Normal</option>
          <option value="4">Large</option>
          <option value="5">Larger</option>
        </select>
      </div>
      <div
        ref={ref}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-label="Meeting notes"
        data-placeholder={placeholder}
        className="rich-notes h-48 overflow-y-auto overflow-x-hidden bg-white px-3 py-3 text-sm text-zinc-900 outline-none empty:before:text-zinc-400 empty:before:content-[attr(data-placeholder)] dark:bg-zinc-800 dark:text-zinc-100"
        style={{ height: minHeight, minHeight }}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          emit();
        }}
        onMouseUp={saveRange}
        onKeyUp={saveRange}
        onInput={() => {
          saveRange();
          emit();
        }}
        onPaste={(e) => {
          const html = e.clipboardData.getData("text/html");
          const text = e.clipboardData.getData("text/plain");
          if (!html && !text) return;
          e.preventDefault();
          const fragment =
            text.includes("\n")
              ? notesHtmlFromPlain(text)
              : html
                ? extractPastedHtml(html)
                : notesHtmlFromPlain(text);
          insertHtmlAtCaret(fragment);
          emit();
        }}
      />
    </div>
  );
}
