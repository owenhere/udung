"use client";

import html2canvas from "html2canvas";
import { jsPDF } from "jspdf";

export async function captureIframeAsPdf(iframeId: string, filename: string): Promise<void> {
  const iframe = document.getElementById(iframeId) as HTMLIFrameElement | null;
  if (!iframe?.contentDocument?.body) {
    throw new Error("Iframe not found or not loaded");
  }
  const body = iframe.contentDocument.body;
  const canvas = await html2canvas(body, {
    scale: 2,
    useCORS: true,
    allowTaint: true,
    logging: false,
    backgroundColor: "#ffffff",
  });
  const imgData = canvas.toDataURL("image/png", 1.0);
  const pdf = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4",
  });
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
