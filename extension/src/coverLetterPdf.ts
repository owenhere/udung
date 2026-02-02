import { jsPDF } from "jspdf";

const MARGIN = 20;
const LINE_HEIGHT = 6;
const FONT_SIZE = 12;

export function downloadCoverLetterPdf(text: string, filename: string): void {
  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const contentWidth = pageWidth - 2 * MARGIN;
  const maxY = pageHeight - MARGIN;

  pdf.setFontSize(FONT_SIZE);
  pdf.setFont("helvetica", "normal");

  const safe = (text || "").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const paragraphs = safe.split(/\r?\n/);
  let y = MARGIN;

  for (const para of paragraphs) {
    const lines = pdf.splitTextToSize(para, contentWidth);
    for (const line of lines) {
      if (y + LINE_HEIGHT > maxY) {
        pdf.addPage();
        y = MARGIN;
      }
      pdf.text(line, MARGIN, y);
      y += LINE_HEIGHT;
    }
    y += LINE_HEIGHT * 0.3;
  }

  pdf.save(filename);
}
