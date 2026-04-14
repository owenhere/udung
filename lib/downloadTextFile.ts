/** Safe single segment for a download filename (no path separators). */
export function sanitizeFilenamePart(name: string, fallback: string): string {
  const t = name.replace(/[/\\:*?"<>|\n\r]/g, "-").trim();
  return t.slice(0, 80) || fallback;
}

export function downloadTextFile(content: string, filename: string): void {
  const name = filename.toLowerCase().endsWith(".txt") ? filename : `${filename}.txt`;
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
