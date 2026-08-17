"use client";

import html2canvas from "html2canvas";
import { jsPDF } from "jspdf";
import type { ResumeData, ExperienceItem } from "@/types";
import { normalizeEmail, normalizeLinkedInUrl } from "@/lib/linkedin-url";

const PDF_MARGIN_MM = 12;
const LINE_HEIGHT_MM = 5;
const SECTION_TITLE_SIZE = 11;
const BODY_SIZE = 10;
const SUBTITLE_SIZE = 10;

function getExpDescription(exp: ExperienceItem & { description?: string | string[] }): string {
  const lines = (exp as { descriptionLines?: string[] }).descriptionLines;
  if (Array.isArray(lines) && lines.length > 0) return lines.join("\n");
  const d = (exp as { description?: string | string[] }).description;
  if (typeof d === "string" && d.trim()) return d;
  if (Array.isArray(d) && d.length > 0) return d.join("\n");
  return "";
}

/**
 * Build PDF from resume data with proper page breaks (no mid-sentence cuts) and outline/bookmarks for ATS and readers.
 */
export async function generateResumePdfFromData(resume: ResumeData, filename: string): Promise<void> {
  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const contentWidth = pageWidth - 2 * PDF_MARGIN_MM;
  const pageBottom = pageHeight - PDF_MARGIN_MM;
  let y = PDF_MARGIN_MM;
  let currentPage = 1;

  // ATS-friendly metadata
  pdf.setProperties({
    title: `${resume.info.name} - Resume`,
    subject: "Resume",
    author: resume.info.name,
    creator: "Resume Generator",
  });
  if (typeof pdf.setDisplayMode === "function") {
    (pdf as { setDisplayMode?: (a: string, b: string, c?: string) => void }).setDisplayMode?.("original", "continuous", "UseOutlines");
  }

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageBottom) {
      pdf.addPage();
      currentPage += 1;
      y = PDF_MARGIN_MM;
    }
  };

  const addParagraph = (text: string, opts: { fontSize?: number; bold?: boolean } = {}) => {
    if (!text?.trim()) return;
    const fontSize = opts.fontSize ?? BODY_SIZE;
    pdf.setFontSize(fontSize);
    pdf.setFont("helvetica", opts.bold ? "bold" : "normal");
    const lines = pdf.splitTextToSize(text.trim(), contentWidth);
    const lineHeight = LINE_HEIGHT_MM * (fontSize / BODY_SIZE);
    ensureSpace(lines.length * lineHeight);
    for (const line of lines) {
      pdf.text(line, PDF_MARGIN_MM, y);
      y += lineHeight;
    }
    y += lineHeight * 0.4;
  };

  const addSectionTitle = (title: string, addToOutline = true) => {
    ensureSpace(LINE_HEIGHT_MM * 1.8);
    if (addToOutline && typeof (pdf as { outline?: { add: (p: null, t: string, o: { pageNumber: number }) => void } }).outline?.add === "function") {
      (pdf as { outline: { add: (p: null, t: string, o: { pageNumber: number }) => void } }).outline.add(null, title, { pageNumber: currentPage });
    }
    pdf.setFontSize(SECTION_TITLE_SIZE);
    pdf.setFont("helvetica", "bold");
    pdf.setTextColor(40, 40, 40);
    pdf.text(title, PDF_MARGIN_MM, y);
    y += LINE_HEIGHT_MM * 1.2;
    pdf.setDrawColor(200, 200, 200);
    pdf.line(PDF_MARGIN_MM, y, PDF_MARGIN_MM + contentWidth, y);
    y += LINE_HEIGHT_MM * 0.8;
    pdf.setTextColor(0, 0, 0);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(BODY_SIZE);
  };

  const addSubSectionTitle = (title: string) => {
    ensureSpace(LINE_HEIGHT_MM * 1.2);
    pdf.setFontSize(SUBTITLE_SIZE);
    pdf.setFont("helvetica", "bold");
    pdf.text(title, PDF_MARGIN_MM, y);
    y += LINE_HEIGHT_MM;
    pdf.setFont("helvetica", "normal");
  };

  // Header
  pdf.setFontSize(14);
  pdf.setFont("helvetica", "bold");
  pdf.text(resume.info.name, PDF_MARGIN_MM, y);
  y += LINE_HEIGHT_MM;
  pdf.setFontSize(BODY_SIZE);
  pdf.setFont("helvetica", "normal");
  if (resume.info.title) {
    pdf.text(resume.info.title, PDF_MARGIN_MM, y);
    y += LINE_HEIGHT_MM;
  }
  const contact = [
    resume.info.location,
    normalizeEmail(resume.info.email),
    resume.info.phone,
    normalizeLinkedInUrl(resume.info.linkedin),
  ]
    .filter(Boolean)
    .join(" | ");
  if (contact) {
    pdf.setFontSize(9);
    pdf.text(contact, PDF_MARGIN_MM, y);
    y += LINE_HEIGHT_MM * 1.2;
    pdf.setFontSize(BODY_SIZE);
  }
  y += LINE_HEIGHT_MM * 0.5;

  // Summary
  if (resume.summary?.trim()) {
    addSectionTitle("Summary");
    addParagraph(resume.summary);
  }

  // Skills (with subcategories for ATS)
  if (resume.skills?.length) {
    addSectionTitle("Skills");
    for (const cat of resume.skills) {
      if (!cat.category && (!cat.skills?.length)) continue;
      ensureSpace(LINE_HEIGHT_MM * 2);
      addSubSectionTitle(cat.category || "Skills");
      addParagraph(Array.isArray(cat.skills) ? cat.skills.join(", ") : "");
    }
  }

  // Experience (subcategory = each job)
  if (resume.experience?.length) {
    addSectionTitle("Experience");
    for (const exp of resume.experience) {
      ensureSpace(LINE_HEIGHT_MM * 3);
      const jobTitle = `${exp.title}${exp.company ? ` — ${exp.company}` : ""}`;
      addSubSectionTitle(jobTitle);
      const meta = [exp.location, exp.startDate, exp.endDate].filter(Boolean).join(" | ");
      if (meta) addParagraph(meta, { fontSize: 9 });
      addParagraph(getExpDescription(exp));
    }
  }

  // Education
  if (resume.education?.length) {
    addSectionTitle("Education");
    for (const edu of resume.education) {
      ensureSpace(LINE_HEIGHT_MM * 2.5);
      const degreeLine = [edu.degree, (edu as { major?: string }).major].filter(Boolean).join(" in ");
      addSubSectionTitle(degreeLine || edu.school);
      const meta = [edu.school, edu.startDate, edu.endDate].filter(Boolean).join(" | ");
      if (meta) addParagraph(meta, { fontSize: 9 });
      if (edu.summary?.trim()) addParagraph(edu.summary);
    }
  }

  // Certifications
  if (resume.certifications?.length) {
    addSectionTitle("Certifications");
    for (const cert of resume.certifications) {
      ensureSpace(LINE_HEIGHT_MM * 2);
      addSubSectionTitle(cert.name);
      const meta = [cert.issuer, cert.date].filter(Boolean).join(" | ");
      if (meta) addParagraph(meta, { fontSize: 9 });
      if (cert.summary?.trim()) addParagraph(cert.summary);
    }
  }

  pdf.save(filename);
}

export async function captureIframeAsPdf(iframeId: string, filename: string): Promise<void> {
  const iframe = document.getElementById(iframeId) as HTMLIFrameElement | null;
  if (!iframe?.contentDocument?.body) {
    throw new Error("Iframe not found or not loaded");
  }
  const doc = iframe.contentDocument;
  const body = doc.body;

  // Remove body margin/padding so PDF has no extra colored border
  const origMargin = body.style.margin;
  const origPadding = body.style.padding;
  const origBg = body.style.backgroundColor;
  body.style.margin = "0";
  body.style.padding = "0";
  body.style.backgroundColor = "#ffffff";
  if (doc.documentElement) {
    doc.documentElement.style.margin = "0";
    doc.documentElement.style.padding = "0";
    doc.documentElement.style.backgroundColor = "#ffffff";
  }

  const canvas = await html2canvas(body, {
    scale: 2,
    useCORS: true,
    allowTaint: true,
    logging: false,
    backgroundColor: "#ffffff",
  });

  // Restore
  body.style.margin = origMargin;
  body.style.padding = origPadding;
  body.style.backgroundColor = origBg;
  if (doc.documentElement) {
    doc.documentElement.style.margin = "";
    doc.documentElement.style.padding = "";
    doc.documentElement.style.backgroundColor = "";
  }

  const pdf = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const contentWidth = pageWidth - 2 * PDF_MARGIN_MM;
  const contentHeight = pageHeight - 2 * PDF_MARGIN_MM;

  // Slice the long image into page-sized chunks and draw each with margins (avoids cut with no padding, adds consistent spacing between pages)
  const scale = contentWidth / canvas.width;
  const chunkHeightPx = contentHeight / scale;
  let drawnPx = 0;
  let isFirstPage = true;

  while (drawnPx < canvas.height) {
    if (!isFirstPage) pdf.addPage();
    isFirstPage = false;

    const sliceHeightPx = Math.min(chunkHeightPx, canvas.height - drawnPx);
    const sliceCanvas = document.createElement("canvas");
    sliceCanvas.width = canvas.width;
    sliceCanvas.height = sliceHeightPx;
    const ctx = sliceCanvas.getContext("2d");
    if (!ctx) break;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, sliceCanvas.width, sliceCanvas.height);
    ctx.drawImage(canvas, 0, drawnPx, canvas.width, sliceHeightPx, 0, 0, canvas.width, sliceHeightPx);
    const sliceData = sliceCanvas.toDataURL("image/png", 1.0);
    const sliceHeightMm = (sliceHeightPx * contentWidth) / canvas.width;
    pdf.addImage(sliceData, "PNG", PDF_MARGIN_MM, PDF_MARGIN_MM, contentWidth, sliceHeightMm);
    drawnPx += sliceHeightPx;
  }

  pdf.save(filename);
}

export async function downloadTextAsPdf(text: string, filename: string): Promise<void> {
  const div = document.createElement("div");
  div.style.position = "absolute";
  div.style.left = "-9999px";
  div.style.width = "210mm";
  div.style.padding = "20mm";
  div.style.fontFamily = "Georgia, serif";
  div.style.fontSize = "12pt";
  div.style.lineHeight = "1.6";
  div.style.backgroundColor = "#ffffff";
  div.style.color = "#000";
  div.innerHTML = `<pre style="white-space: pre-wrap; margin: 0;">${text.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</pre>`;
  document.body.appendChild(div);
  const canvas = await html2canvas(div, { scale: 2, logging: false, backgroundColor: "#ffffff" });
  document.body.removeChild(div);
  const imgData = canvas.toDataURL("image/png", 1.0);
  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const imgWidth = pageWidth;
  const imgHeight = (canvas.height * pageWidth) / canvas.width;
  let heightLeft = imgHeight;
  let position = 0;
  pdf.addImage(imgData, "PNG", 0, position, imgWidth, imgHeight);
  heightLeft -= pageHeight;
  while (heightLeft > 0) {
    position = heightLeft - imgHeight;
    pdf.addPage();
    pdf.addImage(imgData, "PNG", 0, position, imgWidth, imgHeight);
    heightLeft -= pageHeight;
  }
  pdf.save(filename);
}
